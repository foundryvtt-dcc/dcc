# Content Modules Without JavaScript

Adventure and source-book modules are data: compendium packs, art and a
language file. The DCC system supplies the things those modules used to
carry their own script for, so a content module can ship **no JavaScript at
all**:

- the **welcome dialog** with its Import Content button,
- **table registration**: critical hits, fumbles, disapproval, class level
  data and so on, and
- the **pack build scripts** (JSON source to LevelDB and back).

A module with no script keeps working across Foundry versions as long as its
data does, and has nothing to lint, audit or keep in step with its siblings.

## Welcome dialog and content import

Declare the welcome in the module's `module.json`:

```json
{
  "relationships": {
    "systems": [
      { "id": "dcc", "type": "system", "compatibility": { "minimum": "0.70.94" } }
    ]
  },
  "flags": {
    "dcc": {
      "welcome": {
        "langRoot": "DCC.MyAdventure.Welcome",
        "import": { "adventures": "my-adventure-pack" }
      }
    }
  }
}
```

On world load the system then, for each active module that declares one:

1. registers a `showWelcomeDialog` world setting under the **module's** id
   (so it appears with that module in Configure Settings, and a choice saved
   by an older, scripted version of the module still applies), and
2. shows the GM the welcome dialog while that setting is on.

Foundry will not activate a module whose `compatibility.minimum` is above the
installed system's version. A development checkout of the system reports the
version of the last *published* release (`system.json` is only rewritten when
a release is published), so until the release with a new option is out, a
module that requires it stays inactive locally. Lower the minimum in your
working copy while testing and do not commit that.

Remove `esmodules` from the manifest in the same release that adds the flag.
A module that still ran its old welcome script would show two dialogs.

### Options

| Key | Required | Meaning |
|-----|----------|---------|
| `langRoot` | yes | i18n root in the module's own language files. See below. |
| `import.adventures` | no | Adventure pack to import, or an array of them. A bare pack name means a pack of this module; `package.pack` names any pack. Every Adventure in each pack is imported. |
| `import.packs` | no | Packs of any type to offer in a dialog where the GM picks what to import. Used instead of `import.adventures`. Needs 0.70.95. See below. |
| `import.enableNotes` | no | Turn on the GM's Map Notes display after importing an adventure or scenes. Default `true`. |
| `logo` | no | Image path. Defaults to the DCC RPG logo. |
| `showOnUpdate` | no | Also show the dialog once to each GM after the module's version changes, even when they turned it off. Default `false`. |

Without `import` the dialog has no Import Content button.

While an import runs, the button is disabled. When everything is in, the GM
gets a message and the dialog closes. If a pack fails, the GM sees which one
and why, the rest still import, and the dialog stays open.

### Letting the GM choose packs

A source book has many packs, and most of them work straight from the
Compendium Packs tab. List the ones worth importing under `import.packs`, each
with whether it starts checked:

```json
"import": {
  "packs": {
    "my-creatures": true,
    "my-book-text": true,
    "my-armor": false,
    "dcc.dcc-userguide": false
  }
}
```

Import Content then opens a dialog with a checkbox for each pack. The packs
are grouped by document type, in the order they are listed, and use the labels
they have in the manifest's `packs`. An Adventure pack is unpacked into the
world; the documents of any other pack are copied into a folder. Importing
such a pack a second time makes a second copy. A listed pack that doesn't
exist is left out, with a warning in the console.

### Text

The module supplies its own text under `langRoot`. Every key is optional and
may contain HTML:

```json
{
  "DCC": {
    "MyAdventure": {
      "Welcome": {
        "Heading": "Welcome to My Adventure for Foundry VTT!",
        "Info": "<p>Use the Import Content button below to import the adventure into your world. You only need to do this once.</p>",
        "Credits": "<h3>Credits</h3><p>…</p>",
        "Copyright": "<h3>License and Copyright Information</h3><p>…</p>"
      }
    }
  }
}
```

The window title is the module's `title`. The button labels and the "show
this message on startup" text come from the system and are translated there.
A module can override the import button's text with an `ImportContentLabel`
key under `langRoot`.

### Modules that do run code

A module that needs something the manifest cannot express registers its
welcome from code instead, during `init` or `setup`, and may pass a function
as `import`:

```js
Hooks.once('init', () => {
  game.dcc.registerContentWelcome('my-source-book', {
    langRoot: 'DCC.MySourceBook.Welcome',
    showOnUpdate: true,
    import: () => new MyContentImporter().render(true)
  })
})
```

A welcome registered from code replaces one declared in the manifest.

Source: `module/content-welcome.mjs`, `module/welcomeDialog.js`,
`module/content-importer.mjs`.

## Table registration

Needs 0.70.95. A module that ships tables for the system to roll on names them
in `module.json`:

```json
"flags": {
  "dcc": {
    "tables": {
      "criticalHits": { "pack": "my-crits-and-fumbles", "setting": "registerCriticalHits" },
      "fumble": { "pack": "my-crits-and-fumbles", "table": "Table 4-2: Fumbles", "setting": "registerFumbleTable" },
      "levelData": { "pack": "my-class-level-data", "setting": "registerLevelDataPack" }
    }
  }
}
```

| Kind | Takes | Same as the hook |
|------|-------|------------------|
| `criticalHits` | a pack | `dcc.registerCriticalHitsPack` |
| `disapproval` | a pack | `dcc.registerDisapprovalPack` |
| `mightyDeeds` | a pack | `dcc.registerMightyDeedsPack` |
| `levelData` | a pack | `dcc.registerLevelDataPack` |
| `fumble` | a table | `dcc.setFumbleTable` |
| `divineAid` | a table | `dcc.setDivineAidTable` |
| `layOnHands` | a table | `dcc.setLayOnHandsTable` |
| `mercurialMagic` | a table | `dcc.setMercurialMagicTable` |
| `turnUnholy` | a table | `dcc.setTurnUnholyTable` |
| `npcFumbles` | only a setting | none: the system reads the DCC core book's `registerNPCFumbleTables` setting directly |

Each entry has these keys. Use an array of entries to register several packs
of one kind.

| Key | Meaning |
|-----|---------|
| `pack` | A pack of this module, or `package.pack` for any other. |
| `table` | The table's name in that pack, for the kinds that take a table. |
| `setting` | Gives the GM an on/off world setting with this key, on by default, under the module's name in Configure Settings. Without it the entry is always registered. |
| `name`, `hint` | i18n keys in the module's language files, to replace the setting's standard translated text. |

**When converting a module, keep its setting keys.** The setting is registered
under the module's id, so a table that someone turned off stays off only if
the key is the same as before. Changing one of these settings asks for a
reload, because tables are registered as the world loads.

Level data is registered during `init`, because the system loads class
progressions in its `ready` hook. Everything else is registered just before
`dcc.ready`, so the tables are there for any module listening to that hook. As
with the hooks, a table chosen in the system's own settings wins, and
otherwise the first module to register a single table keeps it.

Source: `module/content-tables.mjs`.

## Build scripts

The scripts live in this repo under `scripts/content-module/` and work on
whichever package directory they are run from. A module checked out beside
the system (`Data/modules/<module>` next to `Data/systems/dcc`) needs no
`node_modules` and no scripts of its own:

```json
{
  "scripts": {
    "todb": "node ../../systems/dcc/scripts/content-module/packs.mjs compile",
    "tojson": "node ../../systems/dcc/scripts/content-module/packs.mjs extract"
  }
}
```

| Script | Does |
|--------|------|
| `packs.mjs compile` | For every pack in `module.json` (or `system.json`): JSON source in `<pack path>/src/` to LevelDB in `<pack path>/`. Foundry must not have the world open. |
| `packs.mjs extract` | The reverse: LevelDB to JSON source. |
| `text-tokens.mjs` | Renders a framed name-plaque token for each actor in the module's Adventure pack that has no art, and points the actor at it. Needs ImageMagick, the Duvall Small Caps Bold font and the module's `assets/tokens/text-tokens/text-token-template.psd`. |

The system's own `pnpm run todb` / `pnpm run tojson` run the same `packs.mjs`.
The system's dependencies must be installed (`pnpm install` in the system
checkout). Releases do not use these scripts: `foundry-release-action`
compiles the packs itself.

## Translations through Babele

[Babele](https://gitlab.com/riccisi/foundryvtt-babele) translates compendium
content, but it only looks in folders that some script has registered with it;
it doesn't read module manifests. A module that ships Babele files keeps one
small script for that:

```js
/* global Hooks */

Hooks.once('babele.init', babele => {
  babele.register({ module: 'my-source-book', lang: 'de', dir: 'compendium/de' })
})
```

The hook never fires in a world without Babele.

## Console tools for maintainers

Needs 0.70.96. A GM can run these from the browser console (F12):

- `await game.dcc.checkForBrokenLinks('my-source-book')` lists the links in
  that module's packs that lead nowhere: `@UUID` and `@Compendium` links in any
  text, and the documents that roll table rows point to. Links to a package
  that isn't active count as broken. Without a module id it checks every pack.
- `await game.dcc.createClassLevelItems('my-source-book', ['cleric', 'thief'])`
  creates level items from the module's `assets/json/<class>-combined-chart.json`
  files, one folder per class, to drag into its level data pack. Pass
  `{ img: '...' }` as a third argument for their icon.

Source: `module/content-tools.mjs`.

## Converting an existing module

1. `module.json`: remove `esmodules`, add `flags.dcc.welcome`, set the DCC
   system `compatibility.minimum` to the version that introduced the option
   you use: `0.70.94` for the welcome dialog, `0.70.95` for `tables` and
   `import.packs`. (The welcome dialog arrived in 0.70.91, but couldn't scroll
   in a short window until 0.70.94.)
2. `lang/*.json`: keep `Heading`, `Info`, `Credits` and `Copyright` under the
   welcome root. The title, settings, pack chooser and button label keys are no
   longer read.
3. Delete `module/*.js` and `templates/dialog-welcome.html`.
4. `package.json`: point `todb` / `tojson` at the shared scripts and drop the
   `devDependencies` and the lockfile.

Check the module's packs for anything that called the deleted script (a macro
using a `game.*` helper the module used to define, for example) before
removing it.
