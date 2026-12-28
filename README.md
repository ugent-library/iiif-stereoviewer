# Retroviewer

View scanned stereo cards and glass plates in 3D in a web browser. Retroviewer finds the two photos, aligns them and computes a depth map. Scans stay on your device.

## Synopsis

Open `index.html` in a browser and drop a scan on the page.

Or serve the directory and load a card by URL:

```
python3 -m http.server 8000
```

```
http://localhost:8000/?src=images/card.jpg
```

To use a phone on the same network, replace `localhost` with the address of your computer.

## IIIF

The viewer opens images from any library that offers IIIF manifests and allows other sites to read them:

```
http://localhost:8000/?manifest=https://example.org/iiif/manifest.json
```

- `manifest`: address of a manifest (version 2 or 3), or the number of a Ghent University Library image such as `12291449080009161`
- `page`: which image of the manifest to show, default 1

The title, rights statement and a link to the source are shown below the image.

## Collection

The panel on the left shows the images of a IIIF Collection. The default is `collections/china.json`, stereo photographs of China from Ghent University Library. The buttons beside the picture and the arrow keys move through the images that match the search. To show another one:

```
http://localhost:8000/?collection=https://example.org/iiif/collection.json
```

## Make

```
make start    # color all cards in images, then start the server
make color    # only color the cards that have no color version yet
make serve    # only start the server
make clean    # remove the color versions
make          # show the help
```

Set the port or color strength with `make serve PORT=9000` or `make color SATURATION=0.6`.

## Views

| View | What it does | Needs |
|---|---|---|
| Wiggle | Alternates the two photos | |
| Smooth | Glides between the viewpoints | |
| Tilt | Look around by dragging or tilting the phone | https for tilting |
| Parallel | Left and right photo side by side | Relaxed eyes or a viewer |
| Cross-eyed | The same, swapped | Crossed eyes |
| Anaglyph | Red/cyan image | Red/cyan glasses |

## Options

- Focus: the depth that stands still
- Depth: the strength of the effect in Smooth and Tilt
- Size: the width of the pair in Parallel and Cross-eyed
- Crop: place the frames by hand
- Swap eyes: exchange the photos. Reversed pairs, common on glass plates, are swapped automatically
- Mirror: flip the picture, keeping the depth. Glass plates are mirrored automatically
- Color: show computed colors, if the image has them
- Save PNG, Save GIF: export the current view

The search also covers numbers and texts in the images. They come from two files next to the collection, `china-numbers.tsv` and `china-texts.json`. Run `bin/make-collection.js` after a change. In full screen, the Text button shows the texts of an image. Click on a text to see where it is.

## Colors

Images with a color layer have a Color button. The colors are guesses by the [DDColor](https://github.com/piddnad/DDColor) model, not a historical record. A layer is a small image that the browser adds to the scan.

```
bin/make-colors.js images/china collections/china.json
bin/make-collection.js images/china collections/china.json
```

## Coloring a card

```
bin/colorize.js images/card.jpg
```

This writes `images/card-color.jpg`, which opens in the viewer like any other card. Both photos get matching colors. The colors are guesses by the [DDColor](https://github.com/piddnad/DDColor) model, not a historical record.

- `-s, --saturation <number>`: color strength, default 1

The first run downloads the model (470 MB) to `~/.cache/retroviewer`. After that it works offline.

## Installation

```
git clone https://codeberg.org/phochste/retroviewer.git
```

The viewer has no dependencies. `bin/colorize.js` needs Node.js 20.9 or newer and:

```
npm install
```
