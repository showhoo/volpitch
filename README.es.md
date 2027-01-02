<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <b><a href="README.es.md">Español</a></b></p>

> **¿Video con volumen muy bajo? ¿Practicando una canción en otro tono? Amplifica hasta 600 %, cambia el tono en tiempo real, ajusta la velocidad, ecualizador de 3 bandas y bucle A–B — 100 % local y sin telemetría.**

**VolPitch (音扬)** (`volpitch@isot.si`) es una mesa de trabajo de audio Manifest V3 100 % local y sin telemetría para **Firefox 140.0+** (Escritorio y Android `142.0+`) y **Chrome / Edge 120+**, con motor Web Audio nativo a prueba de políticas CSP estrictas.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Instalar en Microsoft Edge</a></b> · <a href="https://isot.si/volpitch/">Página principal</a> · <a href="BUILD.md">Guía de compilación AMO</a> · <a href="CHROMEWEBSTORE.md">Ficha Chrome Web Store</a> · <a href="LICENSE">Licencia</a></p>

---

## Inicio rápido en 3 pasos

1. Reproduce cualquier video, canción, pódcast o clase en tu navegador.
2. Haz clic en el icono de **VolPitch** (o pulsa `Alt+Shift+A`) para subir el volumen, cambiar semitonos/cents, ajustar velocidad o marcar un bucle A–B.
3. Pulsa `R` (o `Alt+Shift+0`) para restablecer todo en cualquier momento, o marca **Recordar ajustes para este sitio**.

---

## Funciones principales

- **Amplificador 0 %–600 % + Limitador suave**: ganancia hasta `6,0×` con limitador anti-distorsión (`-1 dB`, `12:1`) y vúmetro Canvas en vivo.
- **Pitch Shifter Hann de 4 fases a prueba de CSP**: `±12` semitonos y ajuste fino `±50` cents (ideal para `432 Hz`). 100 % nodos Web Audio nativos sin `AudioWorklet` (ganancia unitaria exacta `1,000`), con bypass de `0 ms` en `0 st / 0¢`.
- **Velocidad sin alterar el tono (`0,25×–4,00×`)**: mantiene `preservesPitch = true` y evita reinicios del reproductor.
- **Estudio de bucle A–B**: marca A y B en un clic, ajuste fino `±0,5 s`, salto a A y contador de repeticiones.
- **EQ de 3 bandas, mezcla Mono y 5 preajustes**: `120 Hz` / `1 kHz` / `6 kHz` (`±12 dB`), Mono y `Flat`, `Voice`, `Bass`, `Night`, `Practice 0.75×`.
- **Selector de pestañas con audio y guardia CORS**: salta o silencia cualquier pestaña sonora; los medios cross-origin sin cabeceras CORS nunca se silencian por accidente.

## Atajos de teclado

- `Alt+Shift+A` — Abrir VolPitch
- `Alt+Shift+Up` / `Alt+Shift+Down` — Subir / bajar volumen (`±25 %`)
- `Alt+Shift+0` (o `R` en el panel) — Restablecer todo

## Compilar y probar desde el código fuente

**Node.js >= 22.0.0** (cero dependencias en tiempo de ejecución):

```bash
npm install
npm run check
```

- [https://isot.si/volpitch/](https://isot.si/volpitch/) · [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)
