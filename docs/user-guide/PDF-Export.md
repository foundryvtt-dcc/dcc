# Exporting to PDF

A Foundry dialog introduces each of the two steps. Step 1 of 2 explains that the next file dialog opens the blank template as the source. Once the PDF is filled, step 2 of 2 has its own **Save PDF** button; clicking it starts your browser's download and, if the browser asks, its save-location dialog. The template and character data are processed locally and not uploaded. No PDF template comes with the system, and it does not remember the last file you selected. Pick a blank copy each time, not an earlier export.

## Exporting a single character

On a **Player** character sheet, open the sheet header menu and choose **Export to PDF**. Only the character's owner or the Judge can do this. In the file picker, select a blank, form-fillable Goodman Games DCC PDF for a single character. Your browser fills it and downloads a new, editable PDF.

### Supported templates

Use one of these eight official single-character sheets: zero-level, cleric, dwarf, elf, halfling, thief, warrior, or wizard. You can download blank sheets from [Goodman Games' DCC RPG character sheets page](https://goodman-games.com/dcc-rpg-character-sheets). The zero-level sheet has boxes for both current and maximum hit points. Class sheets have one hit-point box, which receives the maximum. If the template is for a different class, you'll see a warning and only common fields will be filled.

The four-character template described below is supported only for funnel export. Unrecognized or ambiguous templates and XFA forms aren't supported. Damaged or encrypted PDFs can't be read.

Three unchanged official class templates contain known sample values, not personal data. The export replaces those values. All other templates must be blank, including the portrait box: a previous export with an embedded portrait is rejected even if its text fields are empty.

### What fits on the sheet

The melee and missile attack and damage boxes use the prepared values shown on the Foundry character sheet. Weapon entries include their damage formulas (melee damage is labeled for weapons that can also be thrown), with a redundant trailing `+0` omitted; armor entries show their AC bonuses. An item in a container shows its immediate container in brackets, for example `Torch ×2 [Backpack]`. The Treasure total includes coins stored in containers.

The template's boxes have a fixed size. Combat values and funnel weapon entries can use smaller text to fit. In funnel weapon slots, the damage formula takes priority over the container label and, if necessary, part of the name or the melee label. Text that still doesn't fit is shortened with an ellipsis where possible; the single-character export doesn't add pages. Characters not covered by the standard PDF font use a bundled full Noto Sans Latin font, for example `Ł`. A user-supplied fallback font can cover other scripts such as Chinese, Japanese, Korean or Hebrew. Characters neither font can display appear as `?` with a warning; the original characters remain in the PDF field value.

If the template has a portrait box, the export can include the character's portrait, scaled down if needed. If the image can't be included, the text still exports.

## Exporting a funnel

On the Party sheet, only the Judge can choose **Export funnel to PDF** from the sheet header menu. In the file picker, select the official blank, form-fillable Goodman Games 0-level PDF with four characters on one page.

The export uses the party's existing level-zero **Player** members in roster order and skips everyone else. If there are no eligible characters, nothing is downloaded. The PDF holds up to four characters per page, with extra editable pages appended as needed. Each character's HP box shows their maximum hit points. Equipment lists the character's own money first, then armor, other equipment, all weapons beyond the three weapon slots, and all treasure (including loose items), space permitting. Resolved coin items include nonzero denomination amounts. If any denomination on a coin item is still a roll formula, the whole item is listed by name without an amount.

Your browser downloads `<Party Name>-funnel.pdf`.

## Template folder for one-click exports

In Foundry's system settings, the Judge opens **PDF Template Folder** and uses **Choose folder** to select a folder from the Data source in Foundry's data directory. Choosing a folder scans it for blank PDFs and records which file matches each class sheet, the single-character level-zero sheet, and the 4-up funnel sheet. A filled-in copy is skipped with a warning that names the file. The same window shows the recognized templates and provides **Upload templates** and **Rescan folder** buttons. Upload accepts blank PDF templates and a `.ttf` or `.otf` fallback font, places them in the selected folder, and scans it again.

When a character or funnel has a matching stored template, Export to PDF loads it directly and skips the template picker and step 1 dialog. The Save PDF confirmation remains. If no folder is set, no stored file matches, or the stored file cannot be loaded or filled, a warning says why and the manual file picker flow is used instead. Players only download the template URLs recorded by the Judge; they do not need permission to browse the data directory.

Files in Foundry's data directory are served by URL to anyone who can reach the server and knows the path. Do not put private files in the template folder. Anyone with the URL can download the stored templates.

A user-supplied `.ttf` or `.otf` file in the same folder is recorded as an optional fallback font; if there are several, the first by filename is used. It is used only for characters that Helvetica and the bundled Noto Sans cannot display, such as Chinese, Japanese, Korean or Hebrew text. When applicable, the font is embedded whole and is not subsetted. Its license is the user's responsibility. For Chinese, Noto Sans SC is a good suggestion.
