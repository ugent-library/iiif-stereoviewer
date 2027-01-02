# iiif-stereoviewer

View scanned stereo cards and glass plates in 3D in a web browser. It finds the two photos, aligns them and computes a depth map. Scans stay on your device.

## Synopsis

Open `index.html` in a browser and drop a scan on the page.

Or serve the directory and load a card by URL:

```
python3 -m http.server 8000
```

```
http://localhost:8000/?collection=none&src=images/card.jpg
```

To use a phone on the same network, replace `localhost` with the address of your computer.

## IIIF

The viewer opens images from any library that offers IIIF manifests and allows other sites to read them:

```
http://localhost:8000/?collection=none&manifest=https://example.org/iiif/manifest.json
```

- `manifest`: address of a manifest (version 2 or 3), or the number of a Ghent University Library image such as `12291449080009161`
- `page`: which image of the manifest to show, default 1

The title, rights statement and a link to the source are shown below the image.

## Collection

The panel on the left shows the images of a IIIF Collection. The default is `collections/china.json`, Souvenirs de Chine: stereo photographs of China by Adolphe and Philippe Spruyt, from Ghent University Library. The label of the collection is the title of the page. The buttons beside the picture and the arrow keys move through the images that match the search. To show another one:

```
http://localhost:8000/?collection=https://example.org/iiif/collection.json
```

Use `collection=none` to start without a collection.

A closed collection only shows its own images: files, `src` and other manifests are refused. Souvenirs de Chine is closed. To close another collection, add this to its JSON:

```
"service": [{
  "id": "https://github.com/ugent-library/iiif-stereoviewer",
  "type": "Service",
  "profile": "https://github.com/ugent-library/iiif-stereoviewer#closed"
}]
```

Leave it out to also allow other images.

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
| Anaglyph | Red/cyan or red/blue image | Red/cyan or red/blue glasses |

## Options

The less common ones are under More. Controls folds the bar below the picture to one line with the title, and opens it again. The viewer remembers the choice.

- Focus: the depth that stands still
- Depth: the strength of the effect in Smooth and Tilt
- Size: the width of the pair in Parallel and Cross-eyed
- Glasses: the colors of the glasses in Anaglyph. Red/blue leaves out the green, which some red glasses let through
- Ghost: removes the faint second outline that the red eye sees in Anaglyph. Raise it until the outline is gone
- Zoom: pinch, or tap twice on the picture. Drag to move it. With a mouse, use the wheel in Full screen and Ctrl with the wheel elsewhere. Not in Parallel and Cross-eyed
- Fill: covers the whole screen in Full screen. Drag to see the parts that fall outside
- Crop: place the frames by hand
- Swap eyes: exchange the photos. Reversed pairs, common on glass plates, are swapped automatically
- Mirror: flip the picture, keeping the depth. Glass plates are mirrored automatically. Exceptions are listed in `collections/china-reversed.txt`
- Color: show computed colors, if the image has them. Not in Anaglyph
- Small map: show where the picture was taken, with links to sources, if the place is known
- Save PNG, Save GIF: export the current view

The search also covers numbers, texts, places and handwritten notes. It finds a photograph by the numbers of its other plates too. They come from files next to the collection: `china-numbers.tsv`, `china-texts.json`, `china-places.json` and `china-captions.tsv`, with the notes on the plates, also those in `china-variants.tsv`. Run `bin/make-collection.js` after a change. The Text button shows the texts of an image, and the place if it is known. Click on a text to see where it is. The menus under Filters list the images of a kind, subject or place, and those with certain details, such as "With text" or "Not on the map". They can be combined. The number behind a value counts the images that it gives together with the other menus. Clear shows all images again. The photographs with people close to the camera are in `china-people.txt`. Kinds other than glass plate and photo on card are in `china-kinds.tsv`. To link to the images of a kind: `http://localhost:8000/?kind=Extra glass plate`. The About link opens `china.html`, with the history of the collection. The Query link opens `china-query.html`, see Linked data. Choose "By plate number" to follow the numbers on the plates, with the prints of a photograph side by side.

## Map

A collection with a map opens with it. Each dot is a place, with the number of its images. Click on a dot, or choose a place in the list, to see them. A pin marks the images that are on the map, and the name of the place beside the title opens it there. To link to a place:

```
http://localhost:8000/?place=Dazhimen station, Hankou (Wuhan)
```

The map of Souvenirs de Chine is `collections/china-map.svg`, based on a [map from 1915](https://commons.wikimedia.org/wiki/File:Hankow_1915.jpg). The positions are in `collections/china-places.json`:

- `map`: position on the drawing, `[x, y]`
- `within`: how many meters the place may be off, if the position is an estimate
- `area`: heading in the list. Places without `map` are listed, but not drawn

The viewer takes only shapes, texts and `https` links from the drawing. It styles them by class: `bank`, `depth`, `street`, `road`, `wall`, `rail`, `ties`, `hill`, `house`, `frame`, `town`, `water`, `sight` and `legend`. A `sight` is a name without images, shown when there is room. `data-meter` is the length of a meter on the drawing. Run `bin/make-collection.js` after a change of the positions.

## Infoboxes

Places and subjects can have an infobox, with a picture from Wikimedia Commons and facts from Wikidata and Wikipedia. The places are in `collections/china-places.json`. The subjects are in `collections/china-subjects.json`, with one image of each photograph under `images`, or under `probably` if it is not certain. Choose a subject in the panel to list its images. For both:

- `wikidata`: number in Wikidata
- `related`: for a place, something else that tells about the place, such as a later building on the same spot: `{"wikidata": "Q11121606", "how": "The later building of the bank, on the same spot"}`
- `about`: summary, to use instead of the English article
- `chinese`: name in Chinese, to use instead of the one in Wikidata
- `photo`: name of a picture on Commons to use instead of the one in Wikidata, or `false` for none
- `links`: sources, as a list of `{"label": "...", "url": "https://..."}`

```
bin/make-infoboxes.js collections/china.json
bin/make-collection.js images/china collections/china.json
```

The facts are kept in `collections/china-infoboxes.json` and the pictures in `collections/china-commons`, so the viewer does not need the other sites. The pictures keep their own license, shown below each one. Texts from Wikipedia are CC BY-SA 4.0.

## Similar scenes

The Similar button shows links to similar scenes: other prints of the photograph, and images of the same place or subject. They are found by comparing the thumbnails with the [DINOv2](https://github.com/facebookresearch/dinov2) model, not by hand. The result is kept in `collections/china-similar.json`. Prints of the same photograph come first, with the number on the plate. They are listed in `collections/china-twins.json`, which can be edited by hand. Add other links by hand in `collections/china-related.json`. To compute the similar scenes again, after adding images:

```
bin/make-similar.js collections/china.json
bin/make-collection.js images/china collections/china.json
```

## Colors

Images with a color layer have a Color button. The colors are guesses by the [DDColor](https://github.com/piddnad/DDColor) model, not a historical record. A layer is a small image that the browser adds to the scan. Parts of an image can get a chosen color in `collections/china-tints.json`.

```
bin/make-colors.js images/china collections/china.json
bin/make-collection.js images/china collections/china.json
```

Existing layers are skipped. A print can also get the colors of the glass plate of the same photograph, which is often sharper:

```
rm collections/china-color/BIB.FOT.006362.jpg
bin/make-colors.js --from BIB.GLAS.010733 images/china collections/china.json BIB.FOT.006362
```

## Coloring a card

```
bin/colorize.js images/card.jpg
```

This writes `images/card-color.jpg`, which opens in the viewer like any other card. Both photos get matching colors. The colors are guesses by the [DDColor](https://github.com/piddnad/DDColor) model, not a historical record.

- `-s, --saturation <number>`: color strength, default 1
- `--detail`: also look at enlarged parts of the photos, slower

The first run downloads the model (470 MB) to `~/.cache/iiif-stereoviewer`. After that it works offline.

## Film

```
bin/make-film.js film/souvenirs-de-chine.json movies/souvenirs-de-chine.mp4
```

This makes a video in which the camera moves slowly through the depth of the images. The JSON file lists the images with their titles, places, seconds and camera positions. `from` and `to` hold the center of the view (0 to 1) and the zoom.

- `-m, --music <file>`: add a recording. The film file holds its start, volume and credit
- `-f, --frames <list>`: only write these frames as JPEG, for a quick look, like `300,1200`
- `-i, --images <dir>`: directory with scans, default `images/china`. Missing scans come from the library
- `-j, --jobs <number>`: number of browsers that work together, default 4

It takes about half an hour. The music in the film file is [Imperial China Cinematic](https://www.silvermansound.com/free-music/imperial-china-cinematic) by Shane Ivers, CC BY 4.0. Download it yourself and keep the credit.

## Linked data

The metadata is available as Turtle in [`collections/china.ttl`](https://ugent-library.github.io/iiif-stereoviewer/collections/china.ttl):

| What | How |
|---|---|
| Photograph and its prints | `schema:Photograph`, with a `schema:workExample` for each plate or card |
| Number on the plate | `schema:identifier` of the plate |
| Page in the viewer | `schema:mainEntityOfPage` of the plate or card. Plates without it are only at the library |
| Texts and descriptions | Web Annotations on the scan, with the Chinese text and a translation |
| Handwritten notes | Web Annotations on the scan of the plate, in French with a translation |
| Corrections of the catalogue | Web Annotations on the note of the plate and on the words in the record, with `:difference` `:meaning` or `:spelling` |
| Location | `schema:contentLocation` of the photograph, with coordinates and Wikidata |
| Subjects | `schema:about` of the photograph, with Wikidata. If not certain, also an annotation with `:certainty` `:guess` |
| Certainty of the location | `:certainty` of an annotation on the photograph: `:proven`, `:supported` or `:guess`, and `dwc:coordinateUncertaintyInMeters` of the point |
| Orientation of the scan | `exif:orientation`: 1 is normal, 2 is mirrored |
| Similar scenes | `dcterms:relation` |

[Query the metadata](https://ugent-library.github.io/iiif-stereoviewer/collections/china-query.html) in the browser with SPARQL and [Comunica](https://comunica.dev/). A query can also ask other sources, such as Wikidata. For example, the texts and where they are:

```sparql
PREFIX oa: <http://www.w3.org/ns/oa#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX : <https://ugent-library.github.io/iiif-stereoviewer/collections/china.ttl#>

SELECT ?region ?text WHERE {
  ?annotation oa:hasTarget ?region ; oa:hasBody [ oa:hasPurpose :transcribing ; rdf:value ?text ] .
}
```

After a change, run `bin/make-collection.js` and then:

```
bin/make-linked-data.js collections/china.json
```

The corrections are in `collections/china-corrections.tsv`. The same command writes them as a page of Web Annotations in JSON-LD, [`collections/china-corrections.json`](https://ugent-library.github.io/iiif-stereoviewer/collections/china-corrections.json). For the tables in [`docs/corrections.md`](docs/corrections.md):

```
bin/make-corrections.js collections/china.json docs/corrections.md
```

## Installation

```
git clone https://github.com/ugent-library/iiif-stereoviewer.git
```

The viewer has no dependencies. The query page uses the copy of Comunica in `comunica`. `bin/colorize.js`, `bin/make-similar.js` and `bin/make-linked-data.js` need Node.js 20.9 or newer and:

```
npm install
```

`bin/make-film.js` needs Node.js 22 or newer, Chrome, ffmpeg and preferably the EB Garamond font.

## Sources

The places on the map come with their own links, kept in `collections/china-places.json`. General sources on the China collection:

- Ma Jianxiong, Sun Qingli and Han Shaobin, *Wuhan wanqing yingxiang* (Images of Late Qing Wuhan), Wuhan Publishing House, 2023, ISBN 9787558258282: [book page](https://book.douban.com/subject/36672900/), [article](http://www.xhgmw.com/html/xinwenbaodao/e/2023/0926/29573.html) (Chinese)
- [Souvenirs de Chine](https://www.ugent.be/vandenhove/en/programme/exhibition-archive/souvenirs-de-chine-the-story-of-a-belgian-engineer-and-doctors-in-china-1898-1908), exhibition on the Spruyt doctors, Ghent University
- [Hankow, with Hanyang and Wuchang](https://commons.wikimedia.org/wiki/File:Hankow_1915.jpg), in *An Official Guide to Eastern Asia*, volume IV, Imperial Japanese Government Railways, Tokyo, 1915, the base of the map of the places (public domain)
- [Natural Earth](https://www.naturalearthdata.com/), outline and rivers of the small map (public domain)

## License

The software: [MIT](LICENSE). The metadata in `collections`: [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/) (ODbL). The photographs keep the rights stated in their IIIF manifests.
