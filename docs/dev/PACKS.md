# Pack Management

This document covers working with compendium packs in the DCC system.

## Overview

FoundryVTT uses LevelDB for compendium storage, but we maintain human-readable JSON source files in git. The system provides tools to convert between formats.

## Directory Structure

```
packs/
├── creatures/
│   └── src/
│       ├── monster1.json
│       └── monster2.json
├── spells/
│   └── src/
│       ├── spell1.json
│       └── spell2.json
└── ... (other pack folders)
```

- **Source Files**: `packs/*/src/*.json` - Human-readable JSON (tracked in git)
- **Compiled Packs**: `packs/*.db` - LevelDB format (not tracked in git)

## Commands

| Command | Description |
|---------|-------------|
| `pnpm run tojson` | Extract LevelDB packs → JSON source files |
| `pnpm run todb` | Compile JSON source files → LevelDB packs |

Both run `scripts/content-module/packs.mjs`, which converts every pack listed
in the manifest of the directory it is run from. Foundry must not have the
world open while compiling.

### Packs of a content module

Content modules (adventures, source books) carry no pack scripts and no
`node_modules`. They use the same script from this checkout, so the module
must sit in `Data/modules/` beside `Data/systems/dcc`, and this checkout must
have had `pnpm install` run. From the module's directory:

```bash
npm run todb     # or: node ../../systems/dcc/scripts/content-module/packs.mjs compile
npm run tojson   # or: node ../../systems/dcc/scripts/content-module/packs.mjs extract
```

A module that has not been converted yet still has its own `module/compile*.js`
scripts and needs `npm install` first. See
[CONTENT_MODULES.md](CONTENT_MODULES.md).

## Development Workflow

### Making Changes to Pack Content

1. **Extract current data** (if needed):
   ```bash
   pnpm run tojson
   ```

2. **Edit JSON source files** in `packs/*/src/`

3. **Compile to LevelDB**:
   ```bash
   pnpm run todb
   ```

4. **Test in FoundryVTT**

5. **Commit JSON changes** to git

### Working with FoundryVTT UI

If you prefer editing content in FoundryVTT's UI:

1. Clone repo and run `pnpm install`
2. Run `pnpm run todb` to compile packs
3. Start FoundryVTT and create a test world
4. Enable the DCC system
5. Make changes in Foundry UI
6. Unlock compendium(s) you modified
7. Open the Adventure containing the modified content
8. Right-click Adventure → "Rebuild Adventure"
9. Drag updated folders onto Rebuild dialog
10. Click "Rebuild Adventure"
11. Exit world and quit FoundryVTT
12. Run `pnpm run tojson` to extract changes
13. Commit JSON changes to git

## Important Notes

### Git Tracking
- **DO commit**: JSON source files (`packs/*/src/*.json`)
- **DO NOT commit**: LevelDB files (`*.db`) - these are in `.gitignore`

### Release Process
The GitHub release workflow (`foundry-release-action`) compiles every pack in the manifest itself before packaging, so releases always have compiled packs. It does not use the scripts above.

### Prerequisites
Run `pnpm install` in this checkout. That installs
[foundry-cli](https://github.com/foundryvtt/foundryvtt-cli), which the pack
script uses; no global install is needed.

## Pack Types

| Pack | Contents |
|------|----------|
| `creatures` | NPCs and monsters |
| `spells` | Wizard and cleric spells |
| `equipment` | Weapons, armor, gear |
| `tables` | Rollable tables (crits, fumbles, etc.) |

## Troubleshooting

### Pack not showing in Foundry
- Ensure you ran `pnpm run todb` after editing JSON
- Check that the pack is listed in `system.json`
- Restart FoundryVTT if needed

### JSON extraction failing
- Make sure FoundryVTT is not running
- Check for locked files in the packs directory

### Merge conflicts in pack files
- Always work with JSON source files
- Run `pnpm run tojson` before pulling changes
- Resolve conflicts in JSON, then run `pnpm run todb`

## Related Documentation

- [Development Guide](DEVELOPMENT.md) - General development workflow
- [Release Process](RELEASE_PROCESS.md) - How to create releases
- [LevelDB Workflow](LEVELDB_WORKFLOW.md) - Original detailed workflow
