<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <b><a href="README.fr.md">Français</a></b> · <a href="README.es.md">Español</a></p>

> **Vidéo trop faible ? Besoin de transposer un morceau pour répéter ? Amplification jusqu'à 600 %, transposition temps réel, vitesse, égaliseur 3 bandes et boucle A–B — 100 % local, zéro télémétrie.**

**VolPitch (音扬)** (`volpitch@isot.si`) est un atelier audio Manifest V3 100 % local et sans télémétrie pour **Firefox 140.0+** (Desktop & Android `142.0+`) et **Chrome / Edge 120+**, conçu avec un moteur Web Audio natif insensible aux CSP strictes.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Installer sur Microsoft Edge</a></b> · <a href="https://isot.si/volpitch/">Page d'accueil</a> · <a href="BUILD.md">Guide de compilation AMO</a> · <a href="CHROMEWEBSTORE.md">Fiche Chrome Web Store</a> · <a href="LICENSE">Licence</a></p>

---

## Prise en main en 3 étapes

1. Lancez une vidéo, une musique, un podcast ou un cours en ligne.
2. Cliquez sur l'icône **VolPitch** (ou appuyez sur `Alt+Shift+A`) pour booster le volume, transposer, régler la vitesse ou marquer une boucle A–B.
3. Appuyez sur `R` (ou `Alt+Shift+0`) pour tout réinitialiser, ou cochez **Mémoriser les réglages pour ce site**.

---

## Fonctionnalités clés

- **Amplificateur 0 %–600 % + Limiteur doux** : gain jusqu'à `6,0×` avec limiteur anti-écrêtage (`-1 dB`, `12:1`) et VU-mètre Canvas en direct.
- **Transpositeur 4 phases Hann anti-CSP** : `±12` demi-tons et `±50` cents (accordage `432 Hz`). 100 % nœuds Web Audio natifs sans `AudioWorklet` (somme de fenêtres exactement égale à `1,000`), bypass transparent `0 ms` à `0 st / 0¢`.
- **Vitesse sans altérer la hauteur (`0,25×–4,00×`)** : `preservesPitch = true` et résistance aux réinitialisations du lecteur.
- **Studio de boucle A–B** : pose A/B en un clic, ajustement fin `±0,5 s`, retour à A et compteur de boucles.
- **Égaliseur 3 bandes, Mono & 5 préréglages** : `120 Hz` / `1 kHz` / `6 kHz` (`±12 dB`), mixage Mono et `Flat`, `Voice`, `Bass`, `Night`, `Practice 0.75×`.
- **Sélecteur d'onglets audio & garde CORS** : basculez ou coupez le son de n'importe quel onglet actif ; les flux cross-origin sans en-tête CORS ne sont jamais réduits au silence.

## Raccourcis clavier

- `Alt+Shift+A` — Ouvrir VolPitch
- `Alt+Shift+Up` / `Alt+Shift+Down` — Volume `+25 %` / `-25 %`
- `Alt+Shift+0` (ou `R` dans la fenêtre) — Tout réinitialiser

## Compilation et tests depuis les sources

**Node.js >= 22.0.0** (zéro dépendance d'exécution) :

```bash
npm install
npm run check
```

- [https://isot.si/volpitch/](https://isot.si/volpitch/) · [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)
