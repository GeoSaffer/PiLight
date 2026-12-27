# Sourced by the release scripts. PiLight's plugin registry isn't open source, so an official build takes that part, and
# the public keys that go with it, from outside this repository (src-tauri/build.rs). This finds both, and stops if
# they're missing: a release without them would have no plugins to browse, and couldn't open the ones people have.
#
#   ~/pilight-private/         registry.rs and key-piece.json: where they are on the build VMs
#   ../PiLight-plugins, ~/.config/pilight/plugin-keys    on the Mac that releases
#
# To build your own PiLight you need none of this: npx tauri build.
if [ -z "${PILIGHT_REGISTRY:-}" ]; then
  if [ -f "$HOME/pilight-private/registry.rs" ]; then PILIGHT_REGISTRY=$HOME/pilight-private; else PILIGHT_REGISTRY=$(cd .. && pwd)/PiLight-plugins/registry/app; fi
fi
if [ -z "${PILIGHT_PLUGIN_KEYS:-}" ]; then
  if [ -f "$HOME/pilight-private/key-piece.json" ]; then PILIGHT_PLUGIN_KEYS=$HOME/pilight-private/key-piece.json; else PILIGHT_PLUGIN_KEYS=$HOME/.config/pilight/plugin-keys/key-piece.json; fi
fi
export PILIGHT_REGISTRY PILIGHT_PLUGIN_KEYS
[ -f "$PILIGHT_REGISTRY/registry.rs" ] || { echo "The plugin registry's part isn't at $PILIGHT_REGISTRY (scripts/official.sh)."; exit 1; }
grep -q '"server": *"https://' "$PILIGHT_PLUGIN_KEYS" 2>/dev/null || { echo "$PILIGHT_PLUGIN_KEYS isn't there, or has test keys (scripts/official.sh)."; exit 1; }

# official_has <program>: the finished program really has the registry's part
official_has() {
  if [ "$(LC_ALL=C grep -a -c 'PiLight registry 1' "$1")" -gt 0 ]; then echo "$(basename "$1") has the plugin registry"
  else echo "$1 was built WITHOUT the plugin registry"; return 1; fi
}
