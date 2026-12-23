# Filigrane

Pose un filigrane répété sur un PDF ou une photo (pièce d'identité, RIB, contrat) avant de l'envoyer,
pour qu'une copie qui circule reste liée à son destinataire et à son usage.

Tout se passe dans le navigateur : le document n'est jamais envoyé, et l'outil marche sans Internet.

## Ce qu'il fait

- PDF, JPG, PNG ou WebP en entrée, PDF en sortie. L'original n'est pas modifié.
- Aperçu en direct, page par page, avec la compression réelle quand les pages deviennent des images.
- Opacité, taille et espacement du texte réglables, mémorisés d'une visite à l'autre.
- Trois niveaux de poids, avec une estimation avant de générer.

| Mode | Filigrane | Document |
|---|---|---|
| **Sécurisé** (par défaut) | fondu dans l'image, difficile à retirer | texte non sélectionnable, métadonnées d'origine retirées |
| **Non sécurisé** | facile à retirer avec un éditeur PDF | texte d'un PDF toujours sélectionnable |

Un filigrane décourage la réutilisation d'un document, il ne la rend pas impossible.

## Lancer

Aucune installation ni compilation. La page doit être servie en HTTP : l'ouvrir en double-clic ne
suffit pas. N'importe quel serveur web convient, par exemple :

```bash
git clone https://github.com/McYasik/local_filigrane.git
cd local_filigrane
python3 -m http.server 8000 --bind 127.0.0.1
```

Puis ouvrir <http://localhost:8000/>.

## Limites

- Les PDF à mot de passe et les photos HEIC sont refusés.
- Alléger un PDF demande le mode sécurisé. Un PDF déjà léger peut grossir en devenant une image.
- En mode non sécurisé, le filigrane se limite à l'alphabet latin, et la signature électronique d'un
  PDF signé devient invalide.

## Bibliothèques embarquées

- [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438, licence Apache 2.0 (`lib/pdfjs/`)
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1, licence MIT (`lib/pdf-lib/`)

## Licence

[MIT](LICENSE). Les bibliothèques embarquées gardent leur propre licence, fournie dans leur dossier.
