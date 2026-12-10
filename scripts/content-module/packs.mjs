#!/usr/bin/env node
/**
 * Compile or extract the compendium packs of a Foundry package: this system,
 * or any content module, which then needs no pack scripts or node_modules of
 * its own.
 *
 *   node scripts/content-module/packs.mjs <compile|extract> [packageDir]
 *
 * `packageDir` defaults to the current directory and must hold a `system.json`
 * or `module.json`. Every pack in that manifest is converted between its JSON
 * source (`<pack path>/src/`) and LevelDB (`<pack path>/`). Foundry must not
 * have the package's world open while compiling.
 *
 * From a module checked out beside the system in `Data/modules/`:
 *
 *   node ../../systems/dcc/scripts/content-module/packs.mjs compile
 */
import { compilePack, extractPack } from '@foundryvtt/foundryvtt-cli'
import fs from 'node:fs'
import path from 'node:path'

const [command, packageDir = '.'] = process.argv.slice(2)
if (command !== 'compile' && command !== 'extract') {
  console.error('Usage: packs.mjs <compile|extract> [packageDir]')
  process.exit(1)
}

const manifestPath = ['system.json', 'module.json']
  .map(name => path.join(packageDir, name))
  .find(file => fs.existsSync(file))
if (!manifestPath) {
  console.error(`No system.json or module.json in ${path.resolve(packageDir)}`)
  process.exit(1)
}

const { packs = [] } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

for (const pack of packs) {
  const dir = path.join(packageDir, pack.path ?? `packs/${pack.name}`)
  const src = path.join(dir, 'src')
  if (command === 'compile') {
    if (!fs.existsSync(src)) {
      console.log(`Skipped ${pack.name}: no ${src}`)
      continue
    }
    await compilePack(src, dir)
    console.log(`Compiled pack ${pack.name} to LevelDB.`)
  } else {
    await extractPack(dir, src)
    console.log(`Extracted pack ${pack.name} to JSON.`)
  }
}
