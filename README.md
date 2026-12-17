# Parcelles cadastrales → KML

Page web statique qui génère un fichier KML coloré de parcelles cadastrales, à importer dans [cartes.gouv.fr](https://cartes.gouv.fr). Les parcelles sont lues dans les données ouvertes [Cadastre Etalab](https://cadastre.data.gouv.fr/datasets/cadastre-etalab).

## Utilisation

Saisir ou importer (CSV) une parcelle par ligne : `ID`, `ID;#rrggbb` ou `ID;groupe`. L'ID fait 14 caractères, par exemple `712200000A0001` (INSEE + préfixe + section + numéro). Cliquer ensuite sur *Charger & prévisualiser*, puis sur *Télécharger le KML*.

Le tableau *Couleurs et surfaces* indique, pour chaque groupe (groupe nommé, couleur saisie ou couleur par défaut), le nombre de parcelles et la surface totale en hectares. La surface est la contenance cadastrale Etalab. Après la prévisualisation, cliquez sur la couleur d'un groupe pour la modifier : la carte et le KML sont mis à jour. Chaque dossier de groupe du KML reprend aussi son nombre de parcelles et sa surface.

## Structure

- `public/index.html` : interface
- `public/app.js` : carte Leaflet et interactions
- `public/cadastre.js` : parsing, téléchargement des données Etalab, génération KML
- `netlify.toml` : configuration Netlify (dossier publié, en-têtes de sécurité et CSP)

## Développement local

Ouvrir `public/index.html` directement dans le navigateur, ou lancer :

```sh
npx serve public
```

## Déploiement Netlify

Aucun build n'est nécessaire.

- **Glisser-déposer** : déposer le dossier `public/` sur <https://app.netlify.com/drop>.
- **Git** : pousser le dépôt et l'importer dans Netlify. `netlify.toml` configure le dossier publié (`public`).
- **CLI** : `npx netlify-cli deploy --prod` (le dossier publié est lu dans `netlify.toml`).

Si vous ajoutez une source externe (fonds de carte, API…), mettez à jour la `Content-Security-Policy` dans `netlify.toml`.
