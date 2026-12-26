# Changelog

Novità di ogni versione, in inglese come l'interfaccia. La sezione di una versione diventa il testo della sua release su
GitHub (`scripts/release-notes.mjs`) e la finestra "What's new" al primo avvio (`src/ui/whats-new.js`): senza la sezione
della nuova versione la release non parte.

## 1.0.87

### Fixed
- **Custom cards in the single-file Helios**: card names use their own lettering again, as on the website.
- **Script editor in the single-file Helios**: its icons are back.

## 1.0.86

### New
- **What's new**: the first time you open a new version, this window tells you what changed. You can turn it off here or in Settings, and open it again from there.
- **Updates in the single-file Helios**: when a new version is published, the home shows a notice with an Update button. No more clearing the browser cache by hand. It never interrupts a Duel, and your Decks and profile stay as they are. A copy saved on your computer shows a download link instead.
- **Holiday logo**: the Helios logo dresses up by itself on Christmas Eve and Christmas, New Year's Eve and New Year's Day, Epiphany, 25 April, 2 June, and on 14 October, the Helios birthday.

### Improved
- **Quarter Century Secret Rare**: the "25" watermark is much lighter, so the artwork stays visible.

### Fixed
- **Foils on Pendulum cards**: every rarity now follows the shape of the Pendulum frame, with its wider artwork and its scales.
- **Foil names**: names are coloured to the last letter, without patches or lines around them, on every card frame.
- **Cards without an image**: rarities now fit the frame drawn in their place.
