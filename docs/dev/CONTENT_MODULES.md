# Content Modules Without JavaScript

Adventure and source-book modules are data: compendium packs, art and a
language file. The DCC system supplies the two things those modules used to
carry their own script for, so a content module can ship **no JavaScript at
all**:

- the **welcome dialog** with its Import Content button, and
- the **pack build scripts** (JSON source to LevelDB and back).

A module with no script keeps working across Foundry versions as long as its
data does, and has nothing to lint, audit or keep in step with its siblings.

## Welcome dialog and content import

Declare the welcome in the module's `module.json`:

```json
{
  "relationships": {
    "systems": [
      { "id": "dcc", "type": "system", "compatibility": { "minimum": "0.70.91" } }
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
| `import.enableNotes` | no | Turn on the GM's Map Notes display after importing. Default `true`. |
| `logo` | no | Image path. Defaults to the DCC RPG logo. |
| `showOnUpdate` | no | Also show the dialog once to each GM after the module's version changes, even when they turned it off. Default `false`. |

Without `import` the dialog has no Import Content button.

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

Source: `module/content-welcome.mjs`, `module/welcomeDialog.js`.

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

## Converting an existing module

1. `module.json`: remove `esmodules`, add `flags.dcc.welcome`, set the DCC
   system `compatibility.minimum` to the version that introduced the option
   you use (`0.70.91` for everything on this page).
2. `lang/*.json`: keep `Heading`, `Info`, `Credits` and `Copyright` under the
   welcome root. The title, settings and button label keys are no longer read.
3. Delete `module/*.js` and `templates/dialog-welcome.html`.
4. `package.json`: point `todb` / `tojson` at the shared scripts and drop the
   `devDependencies` and the lockfile.

Check the module's packs for anything that called the deleted script (a macro
using a `game.*` helper the module used to define, for example) before
removing it.
