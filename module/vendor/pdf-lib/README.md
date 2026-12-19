# Vendored PDF assets

Browser ESM distributions, with filenames normalized to `.mjs` for native ESM. Full Apache License 2.0 text is in `APACHE-2.0.txt`; additional embedded-component licenses and retained copyright notices are in `THIRD-PARTY-NOTICES.md`.

## Libraries

- `pdf-lib.esm.min.mjs`: npm `pdf-lib` 1.17.1, from `dist/pdf-lib.esm.min.js` with the dangling source-map comment removed (MIT; `PDF-LIB-LICENSE.md`). Its bundle includes `tslib` 1.11.1 (Apache-2.0), `pako` 1.0.11 and nested `pako` 1.0.10 (MIT and Zlib), `@pdf-lib/upng` 1.0.1 (MIT), and `@pdf-lib/standard-fonts` 1.0.0 (MIT) with Adobe Core 14 AFM metrics and Unicode mapping tables. It also contains base64-arraybuffer code (MIT), `svgPath` code from PDFKit (MIT), and PDF stream decoders from Mozilla PDF.js and XPDF (Apache-2.0).
- `fontkit.esm.min.mjs`: npm `@pdf-lib/fontkit` 1.1.1, from `dist/fontkit.es.min.js`, bundled as standalone ESM with esbuild 0.25.0 and pako 1.0.11 (MIT; `FONTKIT-LICENSE`, `PAKO-LICENSE`). `@pdf-lib/fontkit` is Andrew Dillon's fork of `foliojs/fontkit` by Devon Govett. Its published distribution embeds its browser/runtime dependencies, including `@pdf-lib/brotli`, `@pdf-lib/restructure`, `@pdf-lib/unicode-properties`, `unicode-trie`, `tiny-inflate`, `dfa`, `buffer`, `iconv-lite`, Node/browser stream shims, and HarfBuzz-derived shaper code. Exact versions and notices are in `THIRD-PARTY-NOTICES.md`.

Reproduce the fontkit bundle from an installation whose `pako` is 1.0.11:

```sh
npm exec --package=esbuild@0.25.0 -- esbuild path/to/@pdf-lib/fontkit/dist/fontkit.es.min.js \
  --bundle --format=esm --minify --outfile=fontkit.esm.min.mjs
```

The PDF core 14 fonts (Courier, Helvetica, Times, Symbol, ZapfDingbats) are not embedded as font outlines: `pdf-lib` carries only their Adobe AFM metrics and encoding tables through `@pdf-lib/standard-fonts`. Their notices are retained in `THIRD-PARTY-NOTICES.md`.

## Fonts

- `NotoSans-Regular.ttf`: full static weight-400, width-100 TrueType, internally named DCC PDF Sans Latin. It is Noto Sans from Google Fonts commit `2984c575fdce412ee02b2baaba67672b9a9434d8` (`ofl/notosans/NotoSans[wdth,wght].ttf`; SIL OFL 1.1 notice in `NOTOSANS-OFL.txt`). All glyphs remain available; only the variable axes are normalized. The font is not subset.

Reproduce the font with FontTools 4.69.1:

```sh
python3 -m fontTools.varLib.instancer 'NotoSans[wdth,wght].ttf' wght=400 wdth=100 --output NotoSans-Regular.ttf
```

After instancing, the shipped file renames name-table IDs 1/3/4/6/16/17 to `DCC PDF Sans Latin` / `DCCPDFSansLatin-Regular` to avoid the upstream Reserved Font Name.

Sizes and SHA-256:

| Asset | Bytes | SHA-256 |
|---|---:|---|
| `pdf-lib.esm.min.mjs` | 523373 | `a4eb247afbb2d445e4b0e2ed1e4bee9dd8c7f3a26f5965b9e11afb615d4c53f5` |
| `fontkit.esm.min.mjs` | 977990 | `b7d884ef0048c6e74de9c813d358f5b2e7e707d59916c416146818a48517bca1` |
| `NotoSans-Regular.ttf` | 626316 | `2d244e4f9a74bda2c69ea07c07e6304eb5d6e1c81fa086d924f67713827e2c94` |

No runtime node_modules or build step are needed.
