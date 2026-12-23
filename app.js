// Outil de filigrane, entièrement côté navigateur : aucune requête ne transporte le document.
// pdf.js affiche et rastérise ; pdf-lib écrit le PDF final.
import * as pdfjs from './lib/pdfjs/pdf.min.mjs';
import { PDFDocument, StandardFonts, rgb, degrees, pushGraphicsState, popGraphicsState,
  concatTransformationMatrix } from './lib/pdf-lib/pdf-lib.esm.min.js';

const lib = (chemin) => new URL(`./lib/pdfjs/${chemin}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = lib('pdf.worker.min.mjs');

const $ = (id) => document.getElementById(id);
const CLE = 'filigrane_v1';
const REGLAGES = ['texte', 'securiser', 'poids', 'opacite', 'taille', 'espacement'];
const POIDS = {
  haute: { dpi: 200, qualite: 0.88 },
  moyenne: { dpi: 150, qualite: 0.75 },
  legere: { dpi: 110, qualite: 0.6 },
};
const ANGLE = 30;
const GRIS = 90;
// Liberation Sans et Arial ont les mêmes chasses que l'Helvetica-Bold du PDF : l'aperçu est fidèle.
const POLICE = '"Liberation Sans", Arial, Helvetica, sans-serif';
const PIXELS_MAX = 24e6; // au-delà, un canvas risque d'échouer (plans grand format)
const A4 = [595.28, 841.89];

let doc = null;        // { nom, octets, taille, nbPages, pdf, tache } ou { ..., image }
let pageCourante = 1;
let versionApercu = 0; // invalide les rendus dépassés par un réglage plus récent
let versionFichier = 0;
let versionReglages = 0;
let minuterie = 0;
let urlPage = null;
let urlResultat = null;

// --- Outils -----------------------------------------------------------------------------------

function lireReglages() {
  return {
    texte: $('texte').value.trim(),
    securiser: $('securiser').checked,
    poids: POIDS[$('poids').value],
    opacite: $('opacite').value / 100,
    taille: $('taille').value / 100,
    espacement: $('espacement').value / 100,
  };
}

function formaterPoids(octets) {
  const mo = octets >= 1e6;
  return `${(octets / (mo ? 1e6 : 1e3)).toLocaleString('fr-FR', { maximumFractionDigits: mo ? 1 : 0 })} ${mo ? 'Mo' : 'Ko'}`;
}

function signaler(id, message) {
  $(`erreur-${id}`).textContent = message;
  const champ = $(id);
  if (champ) champ.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function versJpeg(canvas, qualite) {
  return new Promise((ok, ko) => canvas.toBlob(
    (b) => (b ? ok(b) : ko(new Error('Image trop grande pour le navigateur.'))), 'image/jpeg', qualite));
}

// --- Filigrane --------------------------------------------------------------------------------

// Seule source de la géométrie, partagée par le canvas et le PDF. Repère : page telle qu'affichée,
// origine en haut à gauche, y vers le bas. Un rang sur deux est décalé pour ne pas laisser de couloir.
function motif(largeur, hauteur, r) {
  const corps = Math.min(largeur, hauteur) / 32 * r.taille;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `bold 100px ${POLICE}`;
  const long = ctx.measureText(r.texte).width * corps / 100;
  const pasX = long + 3 * corps * r.espacement;
  const pasY = 4.5 * corps * r.espacement;
  const portee = Math.hypot(largeur, hauteur) / 2;
  const cos = Math.cos(ANGLE * Math.PI / 180);
  const sin = Math.sin(ANGLE * Math.PI / 180);
  const points = [];
  const rangs = Math.ceil(portee / pasY);
  const colonnes = Math.ceil(portee / pasX) + 1;
  for (let j = -rangs; j <= rangs; j++) {
    for (let i = -colonnes; i <= colonnes; i++) {
      const u = i * pasX - long / 2 + (j % 2 ? pasX / 2 : 0);
      const v = j * pasY;
      const x = largeur / 2 + u * cos + v * sin;
      const y = hauteur / 2 - u * sin + v * cos;
      // Les textes entièrement hors page sont écartés, sinon ils gonflent le PDF pour rien.
      const dehors = x > largeur + corps || x + long * cos < -corps || y < -corps || y - long * sin > hauteur + corps;
      if (!dehors) points.push([x, y]);
    }
  }
  return { corps, points };
}

// `echelle` = pixels par point PDF.
function marquerCanvas(canvas, largeur, hauteur, echelle, r) {
  if (!r.texte) return;
  const { corps, points } = motif(largeur, hauteur, r);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.fillStyle = `rgba(${GRIS}, ${GRIS}, ${GRIS}, ${r.opacite})`;
  ctx.font = `bold ${corps}px ${POLICE}`;
  for (const [x, y] of points) {
    ctx.setTransform(echelle, 0, 0, echelle, x * echelle, y * echelle);
    ctx.rotate(-ANGLE * Math.PI / 180);
    ctx.fillText(r.texte, 0, 0);
  }
  ctx.restore();
}

// Une page peut être stockée tournée (/Rotate) ou décalée (CropBox) : cette matrice ramène le repère
// affiché au repère interne, pour que le motif ait toujours le même aspect.
function marquerPagePdf(page, police, r) {
  const { x, y, width: l, height: h } = page.getCropBox();
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const [matrice, largeur, hauteur] = {
    0: [[1, 0, 0, 1, x, y], l, h],
    90: [[0, 1, -1, 0, x + l, y], h, l],
    180: [[-1, 0, 0, -1, x + l, y + h], l, h],
    270: [[0, -1, 1, 0, x, y + h], h, l],
  }[rotation];
  const { corps, points } = motif(largeur, hauteur, r);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrice));
  for (const [px, py] of points) {
    page.drawText(r.texte, { x: px, y: hauteur - py, size: corps, font: police,
      rotate: degrees(ANGLE), opacity: r.opacite, color: rgb(GRIS / 255, GRIS / 255, GRIS / 255) });
  }
  page.pushOperators(popGraphicsState());
}

// --- Rendu des pages --------------------------------------------------------------------------

// Page du document en canvas, sans filigrane. Dimensions rendues en points PDF.
async function rasteriser(d, numero, dpi) {
  const canvas = document.createElement('canvas');
  const page = d.pdf ? await d.pdf.getPage(numero) : null;
  let largeur, hauteur;
  if (page) {
    ({ width: largeur, height: hauteur } = page.getViewport({ scale: 1 }));
  } else {
    // Une photo est ramenée au plus grand format tenant dans une page A4, dans son orientation.
    const { width: l, height: h } = d.image;
    const [a, b] = l > h ? [A4[1], A4[0]] : A4;
    const f = Math.min(a / l, b / h);
    [largeur, hauteur] = [l * f, h * f];
  }
  let echelle = Math.min(dpi / 72, Math.sqrt(PIXELS_MAX / (largeur * hauteur)));
  // Agrandir une petite image alourdirait le fichier sans rien apporter.
  if (d.image) echelle = Math.min(echelle, d.image.width / largeur);
  canvas.width = Math.max(1, Math.round(largeur * echelle));
  canvas.height = Math.max(1, Math.round(hauteur * echelle));
  if (page) {
    await page.render({ canvas, viewport: page.getViewport({ scale: echelle }) }).promise;
    page.cleanup();
  } else {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // le JPEG n'a pas de transparence
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(d.image, 0, 0, canvas.width, canvas.height);
  }
  return { canvas, largeur, hauteur, echelle };
}

// --- Génération -------------------------------------------------------------------------------

// Texte réel dans le PDF : léger et sélectionnable, mais limité aux caractères d'Helvetica.
async function policePdf(pdf, texte) {
  const police = await pdf.embedFont(StandardFonts.HelveticaBold);
  try {
    police.encodeText(texte);
  } catch {
    throw new Error('Ce texte contient un caractère impossible sans « Sécuriser » (emoji, alphabet non latin). Retire-le ou coche « Sécuriser ».');
  }
  return police;
}

async function fabriquer(d, r, progression) {
  // PDF non sécurisé : on ajoute le texte par-dessus, le contenu d'origine n'est pas retouché.
  if (d.pdf && !r.securiser) {
    let pdf;
    try {
      pdf = await PDFDocument.load(d.octets, { updateMetadata: false });
    } catch (e) {
      console.error(e);
      throw new Error('Ce PDF est protégé ou abîmé : il ne peut pas être modifié directement. Coche « Sécuriser » pour passer par des images.');
    }
    const police = await policePdf(pdf, r.texte);
    pdf.getPages().forEach((page) => marquerPagePdf(page, police, r));
    return pdf.save();
  }
  // Autres cas : PDF neuf fait d'images, donc sans les métadonnées d'origine (auteur, GPS des photos).
  const pdf = await PDFDocument.create();
  const police = r.securiser ? null : await policePdf(pdf, r.texte);
  for (let n = 1; n <= d.nbPages; n++) {
    progression(n);
    const { canvas, largeur, hauteur, echelle } = await rasteriser(d, n, r.poids.dpi);
    if (r.securiser) marquerCanvas(canvas, largeur, hauteur, echelle, r);
    const jpeg = await versJpeg(canvas, r.poids.qualite);
    canvas.width = canvas.height = 0; // libère la mémoire sans attendre, utile sur les longs PDF
    const image = await pdf.embedJpg(await jpeg.arrayBuffer());
    const page = pdf.addPage([largeur, hauteur]);
    page.drawImage(image, { x: 0, y: 0, width: largeur, height: hauteur });
    if (police) marquerPagePdf(page, police, r);
  }
  return pdf.save();
}

// --- Interface --------------------------------------------------------------------------------

function majTextes() {
  for (const id of ['opacite', 'taille', 'espacement']) $(`v-${id}`).textContent = `${$(id).value} %`;
  const { securiser } = lireReglages();
  $('aide-securiser').textContent = securiser
    ? 'Pages aplaties en images : filigrane difficile à retirer, mais texte non sélectionnable.'
    : 'Texte du document toujours sélectionnable, mais filigrane facile à retirer avec un éditeur PDF.';
  // Sans aplatissement, les images internes d'un PDF ne sont pas recompressées : le réglage serait sans effet.
  const sansEffet = Boolean(doc?.pdf) && !securiser;
  $('poids').disabled = sansEffet;
  $('aide-poids').textContent = sansEffet ? 'Pour alléger un PDF, coche « Sécuriser ».' : '';
}

function oublierResultat() {
  versionReglages++;
  $('resultat').hidden = true;
  $('erreur-generation').textContent = '';
  if (urlResultat) URL.revokeObjectURL(urlResultat);
  urlResultat = null;
}

function demanderApercu(delai = 250) {
  clearTimeout(minuterie);
  versionApercu++;
  minuterie = setTimeout(afficherApercu, delai);
}

// Quand les pages seront des images, l'aperçu est l'image finale, compression comprise.
async function afficherApercu() {
  if (!doc) return;
  const version = ++versionApercu;
  const d = doc;
  const r = lireReglages();
  const compresse = r.securiser || Boolean(d.image);
  try {
    const { canvas, largeur, hauteur, echelle } = await rasteriser(d, pageCourante, compresse ? r.poids.dpi : 150);
    marquerCanvas(canvas, largeur, hauteur, echelle, r);
    const blob = await versJpeg(canvas, compresse ? r.poids.qualite : 0.92);
    if (version !== versionApercu) return;
    if (urlPage) URL.revokeObjectURL(urlPage);
    urlPage = URL.createObjectURL(blob);
    $('page').src = urlPage;
    $('page').alt = `Page ${pageCourante} sur ${d.nbPages} avec le filigrane`;
    $('page').hidden = false;
    $('vide').hidden = true;
    if (compresse) {
      // Extrapolé depuis la page affichée : un ordre de grandeur, le poids exact vient après génération.
      $('aide-poids').textContent = `Environ ${formaterPoids(blob.size * d.nbPages)}, contre ${formaterPoids(d.taille)} pour l'original.`;
    }
  } catch (e) {
    if (version !== versionApercu) return;
    console.error(e);
    $('page').hidden = true;
    $('vide').hidden = false;
    $('vide').textContent = "Impossible d'afficher cette page.";
  }
}

function majNavigation() {
  $('position').textContent = doc ? `Page ${pageCourante} sur ${doc.nbPages}` : '';
  $('precedente').disabled = !doc || pageCourante <= 1;
  $('suivante').disabled = !doc || pageCourante >= doc.nbPages;
  $('zoom').disabled = !doc;
}

function changerPage(pas) {
  pageCourante += pas;
  majNavigation();
  $('annonce').textContent = $('position').textContent;
  demanderApercu(0);
}

async function lireFichier(fichier) {
  const octets = new Uint8Array(await fichier.arrayBuffer());
  const base = { nom: fichier.name, octets, taille: fichier.size };
  // L'en-tête fait foi, pas l'extension : un « .jpg.pdf » peut être l'un ou l'autre.
  const estPdf = new TextDecoder('latin1').decode(octets.subarray(0, 1024)).includes('%PDF-');
  if (!estPdf) {
    try {
      const image = await createImageBitmap(new Blob([octets]), { imageOrientation: 'from-image' });
      return { ...base, image, nbPages: 1 };
    } catch {
      throw new Error("Format non pris en charge. Choisis un PDF, un JPG, un PNG ou un WebP.");
    }
  }
  // Copie des octets : pdf.js transfère le tampon à son worker, pdf-lib en a encore besoin.
  const tache = pdfjs.getDocument({ data: octets.slice(), cMapUrl: lib('cmaps/'), cMapPacked: true,
    standardFontDataUrl: lib('standard_fonts/'), wasmUrl: lib('wasm/'), iccUrl: lib('iccs/') });
  try {
    const pdf = await tache.promise;
    return { ...base, pdf, tache, nbPages: pdf.numPages };
  } catch (e) {
    console.error(e);
    tache.destroy();
    throw new Error(e?.name === 'PasswordException'
      ? "Ce PDF demande un mot de passe. Enregistre-le d'abord sans mot de passe."
      : 'Ce PDF est illisible ou abîmé.');
  }
}

async function chargerFichier(fichier) {
  const version = ++versionFichier;
  oublierResultat();
  signaler('fichier', '');
  // L'ancien document est écarté tout de suite : impossible de générer le mauvais fichier.
  doc?.tache?.destroy();
  doc?.image?.close();
  doc = null;
  versionApercu++;
  $('page').hidden = true;
  $('vide').hidden = false;
  $('vide').textContent = fichier ? 'Lecture du document…' : "Choisis un document pour voir l'aperçu.";
  majNavigation();
  majTextes();
  if (!fichier) return;
  try {
    const lu = await lireFichier(fichier);
    if (version !== versionFichier) { lu.tache?.destroy(); lu.image?.close(); return; }
    doc = lu;
    pageCourante = 1;
    $('annonce').textContent = `Document chargé, ${doc.nbPages} page${doc.nbPages > 1 ? 's' : ''}.`;
    majNavigation();
    majTextes();
    demanderApercu(0);
  } catch (e) {
    if (version !== versionFichier) return;
    $('vide').textContent = 'Aucun aperçu.';
    signaler('fichier', e.message);
    $('fichier').focus();
  }
}

async function generer(evenement) {
  evenement.preventDefault();
  if ($('generer').disabled) return;
  const r = lireReglages();
  signaler('fichier', doc ? '' : 'Choisis un document.');
  signaler('texte', r.texte ? '' : 'Écris le texte du filigrane.');
  if (!doc || !r.texte) { $(doc ? 'texte' : 'fichier').focus(); return; }

  oublierResultat();
  const version = versionReglages;
  const d = doc;
  const bouton = $('generer');
  bouton.disabled = true;
  try {
    const octets = await fabriquer(d, r, (n) => { bouton.textContent = `Page ${n} sur ${d.nbPages}…`; });
    // Un réglage changé pendant le calcul rend ce résultat trompeur : on ne le propose pas.
    if (version !== versionReglages) {
      $('erreur-generation').textContent = 'Réglages modifiés pendant la génération : relance « Générer ».';
      return;
    }
    urlResultat = URL.createObjectURL(new Blob([octets], { type: 'application/pdf' }));
    const lien = $('telecharger');
    lien.href = urlResultat;
    lien.download = `${d.nom.replace(/\.(pdf|jpe?g|png|webp)$/i, '')}_filigrane.pdf`;
    $('bilan').textContent = `Prêt : ${formaterPoids(octets.length)}, contre ${formaterPoids(d.taille)} pour l'original.`;
    $('annonce').textContent = $('bilan').textContent;
    $('resultat').hidden = false;
    lien.click();
  } catch (e) {
    console.error(e);
    if (version === versionReglages) $('erreur-generation').textContent = e.message;
  } finally {
    bouton.disabled = false;
    bouton.textContent = 'Générer';
  }
}

// --- Branchements -----------------------------------------------------------------------------

// Réglages mémorisés d'une visite à l'autre ; jamais le document ni son nom.
try {
  const memo = JSON.parse(localStorage.getItem(CLE)) ?? {};
  for (const id of REGLAGES) {
    if (!(id in memo)) continue;
    if (id === 'securiser') $(id).checked = memo[id]; else $(id).value = memo[id];
  }
  if (!POIDS[$('poids').value]) $('poids').value = 'haute';
} catch { /* mémoire illisible ou bloquée : valeurs par défaut */ }

$('reglages').addEventListener('input', (e) => {
  if (e.target.id === 'fichier') return;
  if (e.target.id === 'texte') signaler('texte', '');
  oublierResultat();
  majTextes();
  demanderApercu();
  try {
    localStorage.setItem(CLE, JSON.stringify(Object.fromEntries(
      REGLAGES.map((id) => [id, id === 'securiser' ? $(id).checked : $(id).value]))));
  } catch { /* stockage bloqué : l'outil marche sans mémoire */ }
});
$('reglages').addEventListener('submit', generer);
$('fichier').addEventListener('change', (e) => chargerFichier(e.target.files[0]));
$('precedente').addEventListener('click', () => changerPage(-1));
$('suivante').addEventListener('click', () => changerPage(1));
$('zoom').addEventListener('click', () => {
  const reel = $('cadre').classList.toggle('reel');
  $('zoom').setAttribute('aria-pressed', String(reel));
});

// Dépôt accepté sur toute la page : lâcher à côté de la zone ouvrirait sinon le fichier dans l'onglet.
addEventListener('dragover', (e) => { e.preventDefault(); $('depot').classList.add('survol'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('depot').classList.remove('survol'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  $('depot').classList.remove('survol');
  if (!e.dataTransfer.files.length) return;
  $('fichier').files = e.dataTransfer.files; // le champ affiche ainsi le bon nom
  chargerFichier(e.dataTransfer.files[0]);
});

majTextes();
majNavigation();
// Firefox restaure le fichier choisi après un rechargement : on le reprend au lieu de l'ignorer.
if ($('fichier').files[0]) chargerFichier($('fichier').files[0]);
