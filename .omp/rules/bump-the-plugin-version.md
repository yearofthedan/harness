---
description: Fires when an edit touches the plugin, to bump its version in the same commit
condition: '.'
scope: tool:edit, tool:write
globs: ["plugin/**"]
---
This edit changes the plugin. Bump `version` in `plugin/package.json` in the same commit: the minor number for a new extension, the patch number for a fix. Installs report that version, so an unbumped change looks like the one before it.
