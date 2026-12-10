import neostandard, { resolveIgnoresFromGitignore } from 'neostandard'

export default [
  // An object holding only `ignores` is a global ignore: these paths are
  // never linted, whatever the configs below say.
  {
    ignores: [
      ...resolveIgnoresFromGitignore(),
      'docs/**',
      'module/vendor/**',
      '.claude/**',
      '.github/**'
    ]
  },
  ...neostandard()
]
