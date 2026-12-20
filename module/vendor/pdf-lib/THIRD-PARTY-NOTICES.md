# Third-party notices for the vendored PDF assets

This file records the copyright notices and licenses for third-party code and
data embedded in `pdf-lib.esm.min.mjs`, `fontkit.esm.min.mjs`, and
`NotoSans-Regular.ttf`. `APACHE-2.0.txt` contains the complete Apache License
2.0 text. The MIT license terms are already reproduced in
`PDF-LIB-LICENSE.md` (and, identically, in `FONTKIT-LICENSE` and
`PAKO-LICENSE`); those terms apply to each MIT-licensed work listed below with
its own copyright notice.

The asset contents were checked against npm `pdf-lib@1.17.1`,
`@pdf-lib/fontkit@1.1.1`, and the package lockfiles. The published
`@pdf-lib/fontkit@1.1.1` unminified distribution was also reproduced from
`Hopding/fontkit` commit `72b8e42bd6a398d496a63a6d483eabeed43861fb` and its
frozen `yarn.lock` (apart from the added source-map trailer), confirming the
bundled dependency versions below. Bundling `dist/fontkit.es.min.js` with
esbuild 0.25.0 and pako 1.0.11 reproduces the vendored fontkit bundle.
Build-only dependencies not present in either built asset are not listed.

## pdf-lib bundle

`pdf-lib.esm.min.mjs` is npm `pdf-lib@1.17.1` `dist/pdf-lib.esm.min.js` with
the trailing source-map comment removed. It embeds:

- `@pdf-lib/standard-fonts@1.0.0` (MIT, Copyright (c) 2018 Andrew Dillon),
  forked from `afm` (MIT, Copyright 2015-2018 Christopher Brown). The
  compressed AFM metrics and encoding tables carry the Adobe and Unicode
  notices reproduced below.
- `@pdf-lib/upng@1.0.1` (MIT, Copyright (c) 2017 Photopea), with its nested
  `pako@1.0.10` copy. pako 1.0.10 and the top-level `pako@1.0.11` both have the
  same MIT and Zlib notices.
- `pako@1.0.11` (MIT and Zlib; another nested pako 1.0.10 is under
  `@pdf-lib/standard-fonts`).
- `tslib@1.11.1` (Apache-2.0; banner retained at the start of the bundle).
- `base64-arraybuffer` code (`Copyright (c) 2012 Niklas von Hertzen`, MIT) in
  `utils/base64` and `@pdf-lib/standard-fonts/es/utils`.
- `svgPath` code adapted from PDFKit (`Copyright (c) 2014 Devon Govett`, MIT).
- Stream decoders adapted from Mozilla PDF.js (`Copyright 2012 Mozilla
  Foundation`, Apache-2.0): `Stream`, `DecodeStream`, `Ascii85Stream`,
  `AsciiHexStream`, `FlateStream`, `LZWStream`, and `RunLengthStream`.
- `FlateStream` adapted from XPDF (`Copyright 1996-2003 Glyph & Cog, LLC`,
  Apache-2.0).

## fontkit bundle

`fontkit.esm.min.mjs` is the `@pdf-lib/fontkit@1.1.1`
`dist/fontkit.es.min.js` ESM distribution, bundled as standalone ESM with
esbuild 0.25.0 and pako 1.0.11. `@pdf-lib/fontkit` is Andrew Dillon's fork of
`foliojs/fontkit` by Devon Govett (`FONTKIT-LICENSE`, MIT); the fork's
published `dist/fontkit.es.js` bundles the following runtime dependencies:

- `@pdf-lib/brotli@0.0.0` (MIT, fork of `brotli.js` by Devon Govett), which
  contains Google's Brotli decoder (`Copyright 2013 Google Inc. All Rights
  Reserved.`, Apache-2.0) and nested `base64-js@1.3.0` (MIT).
- `@pdf-lib/restructure@0.0.1` (MIT, fork of `restructure`, Copyright
  (c) 2015-present Devon Govett, MIT).
- `@pdf-lib/unicode-properties@0.0.1` (`LICENSE`: Copyright 2018, MIT; author
  Andrew Dillon, with Devon Govett credited for the original
  `unicode-properties` project).
- `unicode-trie@0.3.1` (MIT; author Devon Govett; repository `LICENSE` says
  Copyright 2018) with nested `tiny-inflate@1.0.2`, plus top-level
  `tiny-inflate@1.0.3` (both MIT, Copyright (c) 2015-present Devon Govett).
- `base64-js@1.3.1` (MIT, Copyright (c) 2014 Jameson Little).
- `buffer@5.6.0` (MIT, Copyright (c) Feross Aboukhadijeh and other
  contributors; its README also credits Romain Beauxis's MIT module).
- `clone@1.0.4` (MIT, Copyright © 2011-2015 Paul Vorbach).
- `dfa@1.2.0` (MIT; author Devon Govett; package has no LICENSE file).
- `iconv-lite@0.4.24` (MIT, Copyright (c) 2011 Alexander Shtuchkin).
- `process-es6@0.11.6` (MIT, Copyright (c) 2013 Roman Shtylman).
- `safer-buffer@2.1.2` (MIT, Copyright (c) 2018 Nikita Skovoroda).
- `deep-equal@1.1.1` (MIT, Copyright (c) 2012, 2013, 2014 James Halliday,
  2009 Thomas Robinson) and its embedded dependency closure:
  - `define-properties@1.1.3` and `es-abstract@1.17.5` (MIT, Copyright
    (C) 2015 Jordan Harband)
  - `function-bind@1.1.1` (MIT, Copyright (c) 2013 Raynos)
  - `has@1.0.3` (MIT, Copyright (c) 2013 Thiago de Arruda in the upstream
    `LICENSE-MIT`; no license file was shipped in the npm package)
  - `has-symbols@1.0.1` (MIT, Copyright (c) 2016 Jordan Harband)
  - `is-arguments@1.0.4` and `is-regex@1.0.5` (MIT, Copyright (c) 2014 Jordan
    Harband)
  - `is-date-object@1.0.2` (MIT, Copyright (c) 2015 Jordan Harband)
  - `object-keys@1.1.1` (MIT, Copyright (C) 2013 Jordan Harband)
  - `object-is@1.1.2` and `regexp.prototype.flags@1.3.0` (MIT, Copyright
    (c) 2014 Jordan Harband)
- `ieee754@1.1.13` (BSD-3-Clause; notice below).
- `string_decoder@0.10.31` (MIT, Copyright Joyent, Inc. and other Node
  contributors) and browser stream/util modules from
  `rollup-plugin-node-builtins@2.1.2` (package metadata declares ISC; its
  README says MIT except the ES6 browserify ports, which retain the original
  libraries' licenses; the npm package has no LICENSE file or author). Those
  copied modules include Node.js `util` and `readable-stream` code (MIT,
  Copyright Joyent, Inc. and other Node contributors / Node.js contributors),
  `events` (MIT, Gozala/events contributors), and the `inherits`
  implementation (ISC, Copyright (c) Isaac Z. Schlueter; also described in the
  copied file as from Node.js `util`).
- `rollup-plugin-node-globals@1.4.0` (MIT, author Calvin Metcalf; only its
  three-line `global` shim is bundled).
- The font shapers note code ported or borrowed from HarfBuzz; the HarfBuzz
  notice is reproduced below.

## MIT copyright notices

The MIT license terms in `PDF-LIB-LICENSE.md` apply to the following works in
addition to the MIT notices already in `PDF-LIB-LICENSE.md`,
`FONTKIT-LICENSE`, and `PAKO-LICENSE`:

- `pdf-lib@1.17.1`: Copyright (c) 2019 Andrew Dillon.
- `@pdf-lib/fontkit@1.1.1`: Copyright (c) 2018 Andrew Dillon; original
  `fontkit` by Devon Govett.
- `@pdf-lib/standard-fonts@1.0.0`: Copyright (c) 2018 Andrew Dillon; `afm` by
  Christopher Brown, Copyright 2015-2018.
- `pako@1.0.10`, `pako@1.0.11`: Copyright (C) 2014-2017 by Vitaly Puzrin and
  Andrei Tuputcyn.
- `@pdf-lib/upng@1.0.1`: Copyright (c) 2017 Photopea.
- `@pdf-lib/brotli@0.0.0`: MIT; author Andrew Dillon; original `brotli.js` by
  Devon Govett.
- `@pdf-lib/restructure@0.0.1`: Copyright (c) 2018 Andrew Dillon; original
  `restructure` Copyright (c) 2015-present Devon Govett.
- `@pdf-lib/unicode-properties@0.0.1`: Copyright 2018 (exact LICENSE text);
  original contributors include Devon Govett.
- `unicode-trie@0.3.1`: repository `LICENSE` says Copyright 2018.
- `tiny-inflate@1.0.2`, `tiny-inflate@1.0.3`: Copyright (c) 2015-present
  Devon Govett.
- `base64-arraybuffer` (fontkit 0.1.5 and copied utility code in
  pdf-lib/standard-fonts): Copyright (c) 2012 Niklas von Hertzen.
- `base64-js@1.3.0`, `base64-js@1.3.1`: Copyright (c) 2014 Jameson Little.
- `buffer@5.6.0`: Copyright (c) Feross Aboukhadijeh, and other contributors;
  Romain Beauxis is credited in its README.
- `clone@1.0.4`: Copyright © 2011-2015 Paul Vorbach.
- `deep-equal@1.1.1`: Copyright (c) 2012, 2013, 2014 James Halliday, 2009
  Thomas Robinson.
- `dfa@1.2.0`: author Devon Govett (MIT metadata; no copyright year stated).
- `iconv-lite@0.4.24`: Copyright (c) 2011 Alexander Shtuchkin.
- `process-es6@0.11.6`: Copyright (c) 2013 Roman Shtylman.
- `safer-buffer@2.1.2`: Copyright (c) 2018 Nikita Skovoroda.
- `string_decoder@0.10.31`, Node.js `util`/stream modules: Copyright Joyent,
  Inc. and other Node contributors (and Copyright Node.js contributors for
  the readable-stream copy).
- `rollup-plugin-node-globals@1.4.0`: MIT; author Calvin Metcalf.
- `events` browser port: MIT, Gozala/events contributors.
- `pdf-lib` `svgPath` adapted from PDFKit: Copyright (c) 2014 Devon Govett.

## Apache License 2.0 notices

The complete license is in `APACHE-2.0.txt`. It applies to:

- `tslib@1.11.1` and the banner retained at the start of
  `pdf-lib.esm.min.mjs`:

  ```text
  Copyright (c) Microsoft Corporation. All rights reserved.
  Licensed under the Apache License, Version 2.0 (the "License"); you may not use
  this file except in compliance with the License. You may obtain a copy of the
  License at http://www.apache.org/licenses/LICENSE-2.0

  THIS CODE IS PROVIDED ON AN *AS IS* BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  KIND, EITHER EXPRESS OR IMPLIED, INCLUDING WITHOUT LIMITATION ANY IMPLIED
  WARRANTIES OR CONDITIONS OF TITLE, FITNESS FOR A PARTICULAR PURPOSE,
  MERCHANTABLITY OR NON-INFRINGEMENT.

  See the Apache Version 2.0 License for specific language governing permissions
  and limitations under the License.
  ```

- Mozilla Foundation's PDF.js stream implementations (`Copyright 2012 Mozilla
  Foundation`), incorporated into pdf-lib's stream classes as noted above.
- Glyph & Cog, LLC's XPDF `FlateStream` implementation (`Copyright 1996-2003
  Glyph & Cog, LLC`).
- Google Inc.'s Brotli decoder files in `@pdf-lib/brotli/dec` (`Copyright
  2013 Google Inc. All Rights Reserved.`).

## Zlib License

Applies to pako's zlib-derived files (Copyright (C) 1995-2013 Jean-loup Gailly
and Mark Adler; JavaScript additions Copyright (C) 2014-2017 Vitaly Puzrin and
Andrey Tupitsin) and to tiny-inflate's port of Joergen Ibsen's tinf
(Copyright (c) 2003-2019 Joergen Ibsen). The pako JavaScript additions are
also covered by `PAKO-LICENSE`.

```text
Copyright (C) 1995-2013 Jean-loup Gailly and Mark Adler
Copyright (c) 2003-2019 Joergen Ibsen

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.
```

## BSD 3-Clause License (`ieee754@1.1.13`)

Copyright 2008 Fair Oaks Labs, Inc.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## ISC License (`inherits`)

The ISC terms below apply to `inherits`. The npm `rollup-plugin-node-builtins`
package also declares ISC in its metadata and includes no explicit copyright
notice or LICENSE file; its bundled ES6 ports retain the original libraries'
notices listed above.

Copyright (c) Isaac Z. Schlueter

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

## HarfBuzz notice

Fontkit's Arabic, Indic, and layout shapers include code noted as ported from
or based on HarfBuzz. The HarfBuzz license follows:

```text
HarfBuzz is licensed under the so-called "Old MIT" license.  Details follow.
For parts of HarfBuzz that are licensed under different licenses see individual
files names COPYING in subdirectories where applicable.

Copyright © 2010,2011,2012,2013,2014,2015,2016,2017,2018,2019  Google, Inc.
Copyright © 2019  Facebook, Inc.
Copyright © 2012  Mozilla Foundation
Copyright © 2011  Codethink Limited
Copyright © 2008,2010  Nokia Corporation and/or its subsidiary(-ies)
Copyright © 2009  Keith Stribley
Copyright © 2009  Martin Hosken and SIL International
Copyright © 2007  Chris Wilson
Copyright © 2006  Behdad Esfahbod
Copyright © 2005  David Turner
Copyright © 2004,2007,2008,2009,2010  Red Hat, Inc.
Copyright © 1998-2004  David Turner and Werner Lemberg

For full copyright notices consult the individual files in the package.


Permission is hereby granted, without written agreement and without
license or royalty fees, to use, copy, modify, and distribute this
software and its documentation for any purpose, provided that the
above copyright notice and the following two paragraphs appear in
all copies of this software.

IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE TO ANY PARTY FOR
DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES
ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS DOCUMENTATION, EVEN
IF THE COPYRIGHT HOLDER HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH
DAMAGE.

THE COPYRIGHT HOLDER SPECIFICALLY DISCLAIMS ANY WARRANTIES, INCLUDING,
BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
ON AN "AS IS" BASIS, AND THE COPYRIGHT HOLDER HAS NO OBLIGATION TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
```

## Adobe Core 14 AFM metrics and encoding data

`@pdf-lib/standard-fonts@1.0.0` includes metrics and encoding data derived from
Adobe's Core 14 AFM files and Unicode mapping tables. The AFM package's
`MustRead` notice is:

> This file and the 14 PostScript(R) AFM files it accompanies may be used,
> copied, and distributed for any purpose and without charge, with or without
> modification, provided that all copyright notices are retained; that the AFM
> files are not distributed without this file; that all modifications to this
> file or any of the AFM files are prominently noted in the modified file(s);
> and that this paragraph is not modified. Adobe Systems has no responsibility
> or obligation to support the use of the AFM files.

The notice shipped in the 14 AFM metric records:

| Core font | Notice |
|---|---|
| Courier | Copyright (c) 1989, 1990, 1991, 1992, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved. |
| Courier-Bold | Copyright (c) 1989, 1990, 1991, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved. |
| Courier-BoldOblique | Copyright (c) 1989, 1990, 1991, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved. |
| Courier-Oblique | Copyright (c) 1989, 1990, 1991, 1992, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved. |
| Helvetica | Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated.  All Rights Reserved.Helvetica is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Helvetica-Bold | Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated.  All Rights Reserved.Helvetica is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Helvetica-BoldOblique | Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated.  All Rights Reserved.Helvetica is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Helvetica-Oblique | Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated.  All Rights Reserved.Helvetica is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Times-Roman | Copyright (c) 1985, 1987, 1989, 1990, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved.Times is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Times-Bold | Copyright (c) 1985, 1987, 1989, 1990, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved.Times is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Times-BoldItalic | Copyright (c) 1985, 1987, 1989, 1990, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved.Times is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Times-Italic | Copyright (c) 1985, 1987, 1989, 1990, 1993, 1997 Adobe Systems Incorporated.  All Rights Reserved.Times is a trademark of Linotype-Hell AG and/or its subsidiaries. |
| Symbol | Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated. All rights reserved. |
| ZapfDingbats | Copyright (c) 1985, 1987, 1988, 1989, 1997 Adobe Systems Incorporated. All Rights Reserved.ITC Zapf Dingbats is a registered trademark of International Typeface Corporation. |

The Symbol and Zapf Dingbats Unicode mapping tables in `@pdf-lib/standard-fonts`
carry the following original notice (the Win1252 table is sourced from
Unicode's Microsoft CP1252 mapping and has no notice in its source file):

```text
Copyright (c) 1991-2011 Unicode, Inc. All rights reserved.

This file is provided as-is by Unicode, Inc. (The Unicode Consortium). No
claims are made as to fitness for any particular purpose. No warranties of
any kind are expressed or implied. The recipient agrees to determine
applicability of information provided. If this file has been provided on
magnetic media by Unicode, Inc., the sole remedy for any claim will be
exchange of defective media within 90 days of receipt.

Unicode, Inc. hereby grants the right to freely use the information
supplied in this file in the creation of products supporting the
Unicode Standard, and to make copies of this file in any form for
internal or external distribution as long as this notice remains
attached.
```

## Unicode data

Fontkit's generated Arabic/Indic/use trie data in `fontkit.esm.min.mjs` and
`@pdf-lib/unicode-properties` character data are derived from the Unicode
Character Database. The UCD 12.0.0 headers carry `© 2019 Unicode®, Inc.` and
state that Unicode and the Unicode Logo are registered trademarks of Unicode,
Inc. The Unicode data license text (current upstream copy at
<https://www.unicode.org/license.txt>) is:

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```
