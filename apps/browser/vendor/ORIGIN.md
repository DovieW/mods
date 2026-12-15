# Shared package origin

Browser Mods now resolves `@doview/mods-shared` through `file:../../shared`.
The nine functional files in the original 0.1.0 package matched this checkout
byte for byte when the local link replaced the archive. Theme tests and the
production build passed with a fresh install.

The earlier [upstream source](https://github.com/DovieW/dovies-mods-shared/tree/bd82f366920be6b05a589acb0293f8fef80d1e57)
and archived releases remain available. The removed tarball is preserved
in Git history with SHA-256 `fc05b0bb4bc31b383e16df9c38f9f4c1fc1a8c1b3ac36b9d4a570c49ca9aa3ea`.
