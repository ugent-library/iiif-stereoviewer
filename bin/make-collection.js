#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const Stereo = require('../stereo.js');

const USAGE = `Usage: make-collection <directory> <collection.json>

Write a IIIF Collection of the images fetched with fetch-iiif. Thumbnails are
made from the images in <directory> and stored in a directory next to the
collection. Color layers written by make-colors are linked as well. The collection
links to the manifests for the images themselves.

Optional files next to the collection add to the images:
  <collection>-numbers.tsv   image, number written on the plate, remark
  <collection>-texts.json    descriptions and texts that can be read in the image,
                             region is [left, top, width, height] in percent of the scan
  <collection>-variants.tsv  other plates of the photographs: plate, first image of the photograph
  <collection>-captions.tsv  French notes written on the plates: plate, note, translation
  <collection>-kinds.tsv     image, kind to show and filter on, instead of the usual one
  <collection>-places.json   places with their images and reference links,
                             point is [longitude, latitude], map is [x, y] on the map
                             below, within its error in meters, area a heading for the list,
                             certainty the images that are proven, supported or a guess
  <collection>-subjects.json what is in the photographs, with an image of each photograph
                             and its number in Wikidata
  <collection>-infoboxes.json  facts about the places and subjects, written by make-infoboxes
  <collection>-map.svg       map on which the viewer shows the places
  <collection>-similar.json  similar scenes per image, written by make-similar
  <collection>-related.json  lists of images that belong together, added by hand
  <collection>-twins.json    lists of images that are prints of the same photograph
  <collection>-people.txt    photographs with people close to the camera, an image of each
  <collection>-reversed.txt  images to show the other way round: plates that must not be
                             mirrored, and cards that must. Remove their thumbnails
                             after a change
`;

const KINDS = { GLAS: 'Glass plate', FOT: 'Photo on card' };

// One photo of the pair. Glass plates are mirrored, as in the viewer.
async function makeThumbnail(sharp, input, output, reversed) {
  const { width, height } = await sharp(input).metadata();
  const { data, info } = await sharp(input).resize(700).toColourspace('srgb').ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { left, plate } = Stereo.findPhotos(Stereo.toGray(data, info.width, info.height));
  const sx = width / info.width, sy = height / info.height;
  await sharp(input)
    .extract({ left: Math.round(left.x * sx), top: Math.round(left.y * sy), width: Math.floor(left.w * sx), height: Math.floor(left.h * sy) })
    .resize(240, 206).flop(plate !== reversed).toColourspace('srgb').jpeg({ quality: 75, mozjpeg: true }).toFile(output);
}

function readOptional(file, parse, fallback) {
  return fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : fallback;
}

// Number, notes, description and other plates as IIIF metadata.
function makeMetadata(number, captions, about, plates) {
  const entry = (label, value) => ({ label: { en: [label] }, value });
  const metadata = [];
  if (number) metadata.push(entry('Number on the plate', { none: [number] }));
  for (const [plate, note, translation] of captions) metadata.push(entry(`Handwritten on the plate ${plate}`, { fr: [note], en: [translation] }));
  if (about && about.description) metadata.push(entry('Description', { en: [about.description] }));
  if (plates.length) metadata.push(entry('Other plates of this photograph', { none: [plates.join(', ')] }));
  return metadata;
}

// Texts as IIIF annotations.
function makeAnnotations(id, texts) {
  const body = (value, language) => ({ type: 'TextualBody', format: 'text/plain', value, language });
  return [{
    id: `${id}#texts`,
    type: 'AnnotationPage',
    items: texts.map(({ place, text, meaning, region }, i) => ({
      id: `${id}#text-${i + 1}`,
      type: 'Annotation',
      motivation: 'supplementing',
      label: { en: [place] },
      body: [body(text, 'zh-Hant'), body(meaning, 'en')],
      target: region ? `${id}#xywh=pct:${region.join(',')}` : id,
    })),
  }];
}

// Place with its references, as in the navPlace extension of IIIF.
function makePlace(id, { name, note, point, links, area, map, within }, certainty, infobox) {
  const properties = { label: { en: [name] }, area, map, within, certainty, infobox };
  if (note) properties.summary = { en: [note] };
  if (links && links.length) properties.homepage = links.map(({ label, url }) => ({ id: url, type: 'Text', label: { en: [label] }, format: 'text/html' }));
  return {
    id: `${id}#places`,
    type: 'FeatureCollection',
    features: [{ id: `${id}#place`, type: 'Feature', properties, geometry: { type: 'Point', coordinates: point } }],
  };
}

async function main() {
  const [directory, output] = process.argv.slice(2);
  if (!output) throw new Error(`wrong arguments\n\n${USAGE}`);
  const sharp = require('sharp');
  const name = path.parse(output).name, thumbnails = path.join(path.dirname(output), name);
  fs.mkdirSync(thumbnails, { recursive: true });

  const beside = suffix => path.join(path.dirname(output), name + suffix);
  const numbers = readOptional(beside('-numbers.tsv'), s => new Map(s.split('\n').map(line => line.split('\t'))), new Map());
  const texts = readOptional(beside('-texts.json'), JSON.parse, {});

  const places = new Map(readOptional(beside('-places.json'), JSON.parse, []).flatMap(p => p.images.map(image => [image, p])));

  const infoboxes = readOptional(beside('-infoboxes.json'), JSON.parse, {});

  const reversed = new Set(readOptional(beside('-reversed.txt'), s => s.split('\n').filter(Boolean), []));
  const similar = readOptional(beside('-similar.json'), JSON.parse, {});
  const groups = suffix => {
    const others = new Map();
    for (const group of readOptional(beside(suffix), JSON.parse, [])) {
      for (const name of group) others.set(name, [...others.get(name) || [], ...group.filter(n => n !== name)]);
    }
    return others;
  };
  const twins = groups('-twins.json'), related = groups('-related.json');

  const people = new Set(readOptional(beside('-people.txt'), s => s.split('\n').filter(Boolean), []).flatMap(image => [image, ...twins.get(image) || []]));

  // A subject is on all prints of a photograph.
  const subjects = new Map();
  for (const { name: title, wikidata, images, probably = [], links } of readOptional(beside('-subjects.json'), JSON.parse, [])) {
    for (const image of [...images, ...probably]) {
      for (const print of [image, ...twins.get(image) || []]) {
        subjects.set(print, [...subjects.get(print) || [], {
          id: `http://www.wikidata.org/entity/${wikidata}`, type: 'Dataset', label: { en: [title] }, profile: 'https://github.com/ugent-library/iiif-stereoviewer#subject',
          ...probably.includes(image) && { probably: true }, infobox: infoboxes[wikidata] && { ...infoboxes[wikidata], links },
        }]);
      }
    }
  }

  const rows = s => s.split('\n').filter(Boolean).map(line => line.split('\t'));
  const photograph = new Map(readOptional(beside('-variants.tsv'), rows, []));
  const copies = Map.groupBy(photograph.keys(), plate => photograph.get(plate));
  const captions = Map.groupBy(readOptional(beside('-captions.tsv'), rows, []), ([plate]) => photograph.get(plate) || plate);
  const kinds = new Map(readOptional(beside('-kinds.tsv'), rows, []));

  const lines = fs.readFileSync(path.join(directory, 'list.tsv'), 'utf8').split('\n').filter(Boolean).map(line => line.split('\t'));
  const ids = new Map(lines.map(([file, id]) => [path.parse(file).name, id]));
  const items = [];
  let missing = 0;
  for (const [file, id] of lines) {
    const label = path.parse(file).name, kind = kinds.get(label) || KINDS[label.split('.')[1]];
    const input = path.join(directory, file), thumbnail = path.join(thumbnails, `${label}.jpg`);
    if (!fs.existsSync(thumbnail) && fs.existsSync(input)) await makeThumbnail(sharp, input, thumbnail, reversed.has(label));
    const item = { id, type: 'Manifest', label: { none: [label] } };
    if (kind) item.summary = { en: [kind] };
    if (fs.existsSync(thumbnail)) item.thumbnail = [{ id: `${name}/${label}.jpg`, type: 'Image', format: 'image/jpeg' }];
    else missing++;
    const color = `${name}-color/${label}.jpg`;
    if (fs.existsSync(path.join(path.dirname(output), color))) {
      item.seeAlso = [{ id: color, type: 'Image', format: 'image/jpeg', profile: 'https://github.com/ugent-library/iiif-stereoviewer#color-layer' }];
    }
    const same = twins.get(label) || [], alike = [...new Set([...related.get(label) || [], ...similar[label] || []])].filter(name => !same.includes(name));
    const links = [...same.map(name => [name, 'twin']), ...alike.map(name => [name, 'similar'])].filter(([name]) => ids.has(name));
    if (links.length) {
      item.seeAlso = [...item.seeAlso || [], ...links.map(([name, profile]) => ({
        id: ids.get(name), type: 'Manifest', label: { none: [name] }, profile: `https://github.com/ugent-library/iiif-stereoviewer#${profile}`,
      }))];
    }
    if (subjects.has(label)) item.seeAlso = [...item.seeAlso || [], ...subjects.get(label)];
    const marks = [...reversed.has(label) ? ['reversed'] : [], ...people.has(label) ? ['people'] : []];
    if (marks.length) item.service = marks.map(mark => ({ id: 'https://github.com/ugent-library/iiif-stereoviewer', type: 'Service', profile: `https://github.com/ugent-library/iiif-stereoviewer#${mark}` }));
    const metadata = makeMetadata(numbers.get(label), [label, ...same].flatMap(name => captions.get(name) || []), texts[label],
      [label, ...same].flatMap(name => copies.get(name) || []).sort());
    if (metadata.length) item.metadata = metadata;
    if (texts[label] && texts[label].texts) item.annotations = makeAnnotations(id, texts[label].texts);
    if (places.has(label)) {
      const { wikidata, related, certainty = {} } = places.get(label);
      item.navPlace = makePlace(id, places.get(label), Object.keys(certainty).find(level => certainty[level].includes(label)), infoboxes[wikidata || (related && related.wikidata)]);
    }
    items.push(item);
  }

  const pages = [['.html', 'About'], ['-query.html', 'Query']].filter(([suffix]) => fs.existsSync(beside(suffix)))
    .map(([suffix, title]) => ({ id: name + suffix, type: 'Text', format: 'text/html', label: { en: [title] } }));
  const seeAlso = [];
  if (fs.existsSync(beside('.ttl'))) seeAlso.push({ id: `https://ugent-library.github.io/iiif-stereoviewer/collections/${name}.ttl`, type: 'Dataset', format: 'text/turtle', label: { en: ['Linked data'] } });
  if (fs.existsSync(beside('-map.svg'))) seeAlso.push({ id: `${name}-map.svg`, type: 'Image', format: 'image/svg+xml', label: { en: ['Map'] }, profile: 'https://github.com/ugent-library/iiif-stereoviewer#map' });

  fs.writeFileSync(output, JSON.stringify({
    '@context': places.size
      ? ['http://iiif.io/api/extension/navplace/context.json', 'http://iiif.io/api/presentation/3/context.json']
      : 'http://iiif.io/api/presentation/3/context.json',
    id: `https://raw.githubusercontent.com/ugent-library/iiif-stereoviewer/main/collections/${path.basename(output)}`,
    type: 'Collection',
    label: { fr: ['Souvenirs de Chine'] },
    summary: { en: ['Stereo photographs by Adolphe and Philippe Spruyt, early 20th century. Ghent University Library, "Onverwerkt materiaal China".'] },
    // The viewer opens no other images beside this collection.
    service: [{ id: 'https://github.com/ugent-library/iiif-stereoviewer', type: 'Service', profile: 'https://github.com/ugent-library/iiif-stereoviewer#closed' }],
    ...pages.length && { homepage: pages },
    ...seeAlso.length && { seeAlso },
    items,
  }, null, 1) + '\n');
  console.log(`${items.length} images, ${missing} without a thumbnail`);
}

main().catch(error => {
  console.error(`make-collection: ${error.message}`);
  process.exitCode = 1;
});
