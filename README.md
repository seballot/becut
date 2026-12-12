# becut

Génération du **Programme d'activité 2027** de l'association « Ça casse pas quatre pattes à un bécut » en PDF prêt à envoyer aux financeurs.

Le markdown sur Google Drive est la **source de vérité**. Le contenu s'édite dans Drive ; la mise en page, elle, vit ici, en CSS.

```
Drive (source.md)  ──sync──▶  content/source.md + assets/images/
                                      │
                                      ▼
                          HTML + CSS Paged Media (Paged.js)
                                      │
                                      ▼
                            out/becut-programme-2027.pdf
```

## Démarrage

```bash
npm install
npm run sync     # récupère le document Drive, extrait et compresse les images
npm run dev      # préview paginée sur http://localhost:4321
npm run build    # out/becut-programme-2027.pdf
```

`npm run dev` affiche les vraies pages A4 : c'est là qu'on règle la charte, les sauts de page et la taille des images. `npm run build` produit le PDF final (texte sélectionnable, liens cliquables, signets).

## Syntaxe du markdown

Rien de spécifique à apprendre : le document reste du markdown standard, éditable par toute l'équipe.

| Ce que vous écrivez | Ce que ça produit |
|---|---|
| `# Titre` avant le premier `##` | contenu de la page de garde (titre, association, auteurs, contacts, logo) |
| `## Section` | nouvelle page + entrée de sommaire de niveau 1 |
| `### Sous-section` | entrée de sommaire de niveau 2 |
| `#### Détail` | entrée de sommaire de niveau 3 |
| `![Légende](image.jpg)` | image centrée, légende dessous, largeur déduite du format |
| `## Sommaire (automatique)` | remplacé par le sommaire paginé (le texte du titre n'a pas d'importance) |

Les images insérées directement dans Drive (copier-coller) arrivent en base64 dans l'export : le sync les extrait, les recompresse à 1200 px et les remplace par des liens publics `lh3.googleusercontent.com`, que l'aperçu Drive affiche. Le document reste donc lisible, mais ne pèse plus 20 Mo.

## Réglages

Tout est dans `becut.config.json`.

- `images.maxWidth` / `images.jpegQuality` — résolution des images. 1200 px ≈ 180 DPI en pleine largeur.
- `images.overrides` — largeur imposée pour une image précise : `{ "trencadit": { "width": "38%" } }`. La clé est le nom du fichier sans extension (dérivé de la légende).
- `document.tocLevels` — niveaux de titres présents au sommaire.
- `document.pageBreakOnHeadings` — titres qui forcent un saut de page même en `###`, pour éviter qu'une section courte se retrouve seule sur une page.

Par défaut, la largeur d'une image suit son format : portrait ≤ 0,8 → 52 %, carré → 68 %, paysage → 100 %. Une image ne cherche jamais à dépasser 190 mm de haut, pour ne pas monopoliser une page.

## Mise en page

- `src/styles/tokens.css` — palette et familles de polices. C'est ici qu'on change la charte.
- `src/styles/print.css` — pages nommées (`cover`, `frontmatter`, `main`), pied de page avec le folio, en-tête courant, sauts de page, tableaux.
- `src/styles/fonts.css` + `public/fonts/` — polices vendorisées (Fraunces + Source Serif), donc rendu identique partout, sans réseau.

Les polices se retéléchargent avec `node scripts/fetch-fonts.mjs`.

## Compte de service Google

Le sync écrit dans le document : il lui faut un accès en écriture, via un compte de service.

1. [Google Cloud Console](https://console.cloud.google.com/) → créer un projet.
2. Activer **Google Drive API**.
3. **IAM et administration → Comptes de service → Créer**. Nom au choix, pas de rôle requis.
4. Sur le compte créé : **Clés → Ajouter une clé → JSON**. Télécharger.
5. Placer le fichier en `credentials/service-account.json` (le dossier est ignoré par git).
6. Dans Drive, **partager le document markdown ET le dossier des images** avec l'adresse du compte de service (`...@....iam.gserviceaccount.com`), en **Éditeur**.

Le scope demandé est `auth/drive` : un partage explicite sur le document ne suffit pas avec le scope restreint `drive.file`.

Sans cette configuration, `scripts/seed-local.mjs <export.md>` permet de travailler la mise en page à partir d'un export déjà téléchargé.

## Notes d'implémentation

- **Paged.js** fournit les primitives d'impression que Chromium seul n'a pas : `counter(page)`, `target-counter()` (numéros du sommaire), pages nommées, `string-set` pour l'en-tête courant.
- **Playwright** ne fait qu'imprimer le résultat, en attendant l'événement de fin de pagination. Il n'y a donc jamais de page blanche ni de sommaire incomplet.
- Le build lit les images depuis `assets/images/` et non depuis Drive : pas de dépendance réseau ni de permission au moment de générer le PDF.
