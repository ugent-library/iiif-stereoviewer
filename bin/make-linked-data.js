#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const USAGE = `Usage: make-linked-data <collection.json>

Write the metadata of a collection made by make-collection as Turtle, to
<collection>.ttl. Uses the files next to the collection that make-collection
reads, and:
  <collection>-library.tsv   image, catalogue number, archive number, canvas, width,
                             height, rights and notes, all from the library
  <collection>-variants.tsv  other plates of the photographs, not in the collection: plate,
                             first image of the photograph, then as above
  <collection>-captions.tsv  French notes written on those plates: plate, note, translation
`;

const SITE = 'https://ugent-library.github.io/iiif-stereoviewer/';
const PREFIXES = {
  schema: 'https://schema.org/',
  oa: 'http://www.w3.org/ns/oa#',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  dcterms: 'http://purl.org/dc/terms/',
  prov: 'http://www.w3.org/ns/prov#',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  exif: 'http://www.w3.org/2003/12/exif/ns#',
  dwc: 'http://rs.tdwg.org/dwc/terms/',
};
const RIGHTS = {
  'IN COPYRIGHT': 'http://rightsstatements.org/vocab/InC/1.0/',
  'COPYRIGHT UNDETERMINED': 'http://rightsstatements.org/vocab/UND/1.0/',
};
const ODBL = 'https://opendatacommons.org/licenses/odbl/1-0/';
const CERTAINTY = {
  proven: 'The name of the place can be read in the picture, or stands in a handwritten note on a plate of the photograph.',
  supported: 'A publication names the place, or it is recognized on other pictures.',
  guess: 'Probable, but not settled by a text or another picture.',
};
const NORMAL = 1, MIRRORED = 2; // orientation as in EXIF

async function main() {
  const [collection] = process.argv.slice(2);
  if (!collection) throw new Error(`wrong arguments\n\n${USAGE}`);
  const { Writer, DataFactory: { namedNode, literal } } = require('n3');
  const { dir, name } = path.parse(collection);
  const read = suffix => fs.readFileSync(path.join(dir, name + suffix), 'utf8');
  const rows = text => text.split('\n').filter(Boolean).map(line => line.split('\t'));

  const { label, items } = JSON.parse(read('.json'));
  const numbers = new Map(rows(read('-numbers.tsv'))), texts = JSON.parse(read('-texts.json')), places = JSON.parse(read('-places.json'));
  const similar = JSON.parse(read('-similar.json')), twins = JSON.parse(read('-twins.json')), related = JSON.parse(read('-related.json'));
  const reversed = new Set(rows(read('-reversed.txt')).flat());
  const library = new Map(rows(read('-library.tsv')).map(([image, ...rest]) => [image, rest]));

  const variants = rows(read('-variants.tsv')), variantsOf = Map.groupBy(variants, ([, image]) => image);

  const captions = new Map(rows(read('-captions.tsv')).map(([plate, ...rest]) => [plate, rest]));

  const file = `${SITE}${path.basename(dir)}/${name}.ttl`;
  const writer = new Writer({ prefixes: { '': `${file}#`, ...PREFIXES } });
  const iri = value => namedNode(value.replace(/^(\w*):(?!\/\/)/, (_, p) => (p ? PREFIXES[p] : `${file}#`)));
  const typed = (value, type) => literal(String(value), iri(`xsd:${type}`));
  // Values without a term are links, lists give one statement each.
  const add = (subject, properties) => {
    for (const [property, values] of Object.entries(properties)) {
      for (const value of [values].flat()) if (value) writer.addQuad(iri(subject), iri(property === 'a' ? 'rdf:type' : property), typeof value === 'string' ? iri(value) : value);
    }
  };

  add(file, {
    a: 'schema:Dataset',
    'schema:name': literal(`Metadata of ${label.fr[0]}`, 'en'),
    'schema:description': literal('Descriptions, texts, places, orientation, matching prints and other plates of the stereo photographs of China by Adolphe and Philippe Spruyt. Annotations by :reader were made by a computer and not checked by an expert, and so were the places, the matching prints and plates, the orientation and the similar scenes.', 'en'),
    'schema:license': ODBL,
    'schema:about': ':collection',
    'schema:isBasedOn': `${SITE}${path.basename(dir)}/${name}.json`,
  });
  add(':collection', {
    a: 'schema:Collection', 'schema:name': literal(label.fr[0], 'fr'), 'schema:creator': [':adolphe-spruyt', ':philippe-spruyt'],
    'schema:holdingArchive': ':library', 'schema:mainEntityOfPage': SITE,
  });
  add(':library', { a: 'schema:Library', 'schema:name': literal('Ghent University Library', 'en'), 'schema:url': 'https://lib.ugent.be/' });
  add(':adolphe-spruyt', { a: 'schema:Person', 'schema:name': literal('Adolphe Spruyt'), 'schema:deathDate': typed(1956, 'gYear') });
  add(':philippe-spruyt', { a: 'schema:Person', 'schema:name': literal('Philippe Spruyt'), 'schema:deathDate': typed(1908, 'gYear') });
  add(':reader', { a: 'prov:SoftwareAgent', 'rdfs:label': literal('Claude, an AI model by Anthropic', 'en') });

  const subjectsOf = new Map();
  for (const { name: title, wikidata, images, probably = [] } of fs.existsSync(path.join(dir, `${name}-subjects.json`)) ? JSON.parse(read('-subjects.json')) : []) {
    add(`http://www.wikidata.org/entity/${wikidata}`, { 'rdfs:label': literal(title, 'en') });
    for (const image of [...images, ...probably]) subjectsOf.set(image, [...subjectsOf.get(image) || [], [wikidata, probably.includes(image)]]);
  }

  const placeOf = new Map(), certaintyOf = new Map();
  for (const { name: title, note, point: [longitude, latitude], within, wikidata, related: other, links, images, certainty } of places) {
    const place = `:place-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
    add(place, {
      a: 'schema:Place', 'schema:name': literal(title, 'en'), 'schema:description': note && literal(note, 'en'), 'schema:geo': `${place}-point`,
      'schema:sameAs': wikidata && `http://www.wikidata.org/entity/${wikidata}`, 'rdfs:seeAlso': [...(links || []).map(l => l.url), other && `http://www.wikidata.org/entity/${other.wikidata}`],
    });
    add(`${place}-point`, { a: 'schema:GeoCoordinates', 'schema:latitude': typed(latitude, 'decimal'), 'schema:longitude': typed(longitude, 'decimal'), 'dwc:coordinateUncertaintyInMeters': within && typed(within, 'integer') });
    for (const image of images) placeOf.set(image, place);
    for (const level in certainty) for (const image of certainty[level]) certaintyOf.set(image, level);
  }

  const annotate = (annotation, motivation, target, bodies, title) => {
    add(annotation, {
      a: 'oa:Annotation', 'rdfs:label': title && literal(title, 'en'), 'oa:motivatedBy': motivation, 'dcterms:creator': ':reader',
      'oa:hasTarget': target, 'oa:hasBody': bodies.map((_, i) => `${annotation}-body-${i + 1}`),
    });
    bodies.forEach(([value, language, purpose], i) => add(`${annotation}-body-${i + 1}`, {
      a: 'oa:TextualBody', 'rdf:value': literal(value, language), 'dcterms:language': literal(language), 'oa:hasPurpose': purpose,
    }));
  };

  // A photograph is the work, its plates and cards are the prints.
  const printsOf = new Map(twins.flatMap(group => group.map(image => [image, group])));
  for (const { id, label: { none: [image] } } of items) {
    const [catalogue, archive, scan, width, height, rights, notes] = library.get(image);
    const prints = printsOf.get(image) || [image], photograph = `:photograph-${prints[0]}`, plate = image.includes('.GLAS.'), number = numbers.get(image);
    if (prints[0] === image) {
      const located = prints.filter(p => placeOf.has(p)).slice(0, 1);
      add(photograph, {
        a: 'schema:Photograph', 'schema:creator': [':adolphe-spruyt', ':philippe-spruyt'],
        'schema:dateCreated': literal('begin 20e eeuw', 'nl'), 'schema:isPartOf': ':collection',
        'schema:contentLocation': located.map(p => placeOf.get(p)), 'schema:workExample': [...prints, ...(variantsOf.get(image) || []).map(([plate]) => plate)].map(p => `:${p}`),
      });
      for (const [subject, probably] of prints.flatMap(p => subjectsOf.get(p) || [])) {
        add(photograph, { 'schema:about': `http://www.wikidata.org/entity/${subject}` });
        if (probably) add(`${photograph}-${subject}`, {
          a: 'oa:Annotation', 'oa:motivatedBy': 'oa:identifying', 'dcterms:creator': ':reader', 'oa:hasTarget': photograph,
          'oa:hasBody': `http://www.wikidata.org/entity/${subject}`, ':certainty': ':guess',
        });
      }
      for (const p of located) {
        add(`${photograph}-place`, {
          a: 'oa:Annotation', 'oa:motivatedBy': 'oa:identifying', 'dcterms:creator': ':reader', 'oa:hasTarget': photograph, 'oa:hasBody': placeOf.get(p),
          ':certainty': `:${certaintyOf.get(p)}`,
        });
      }
    }
    add(`:${image}`, {
      a: 'schema:VisualArtwork', 'schema:name': literal(image), 'schema:identifier': [literal(image), literal(archive), literal(catalogue), number && `:${image}-number`],
      'schema:exampleOfWork': photograph, 'schema:material': literal(plate ? 'glass' : 'paper', 'en'), 'schema:artform': literal(plate ? 'stereo glass plate' : 'stereo photograph on card', 'en'),
      'schema:sameAs': `https://lib.ugent.be/catalog/${catalogue}`, 'schema:subjectOf': id, 'schema:image': scan,
      'skos:note': notes.split(' | ').map(n => literal(n, 'nl')), 'dcterms:relation': [...new Set([...related.filter(g => g.includes(image)).flat(), ...similar[image] || []])].filter(s => s !== image && !prints.includes(s)).map(s => `:${s}`),
    });
    if (number) add(`:${image}-number`, { a: 'schema:PropertyValue', 'schema:propertyID': literal('number on the plate', 'en'), 'schema:value': typed(number, 'integer') });

    const about = texts[image] || {};
    // Plates are scanned in mirror image, unless known otherwise. Without number, text or other print nothing shows it.
    const known = !plate || number || reversed.has(image) || prints.length > 1 || about.texts;
    add(scan, {
      a: 'schema:ImageObject', 'schema:width': typed(width, 'integer'), 'schema:height': typed(height, 'integer'), 'dcterms:rights': RIGHTS[rights],
      'exif:orientation': known && typed(plate !== reversed.has(image) ? MIRRORED : NORMAL, 'integer'),
    });

    if (about.description) annotate(`:${image}-description`, 'oa:describing', scan, [[about.description, 'en', 'oa:describing']]);
    (about.texts || []).forEach(({ place, text, meaning, region }, i) => {
      const pixels = region && region.map((v, k) => Math.round(v / 100 * (k % 2 ? height : width)));
      annotate(`:${image}-text-${i + 1}`, 'http://iiif.io/api/presentation/3#supplementing', pixels ? `${scan}#xywh=${pixels}` : scan,
        [[text, /\p{Script=Han}/u.test(text) ? 'zh-Hant' : 'und', ':transcribing'], [meaning, 'en', ':translating']], place);
      if (pixels) add(`${scan}#xywh=${pixels}`, { 'dcterms:isPartOf': scan });
    });
  }
  for (const [plate, image, catalogue, archive, scan, width, height, rights, notes] of variants) {
    add(`:${plate}`, {
      a: 'schema:VisualArtwork', 'schema:name': literal(plate), 'schema:identifier': [literal(plate), literal(archive), literal(catalogue)],
      'schema:exampleOfWork': `:photograph-${image}`, 'schema:material': literal('glass', 'en'), 'schema:artform': literal('stereo glass plate', 'en'),
      'schema:sameAs': `https://lib.ugent.be/catalog/${catalogue}`, 'schema:subjectOf': scan.replace(/canvas.*\?/, 'manifest?'), 'schema:image': scan,
      'skos:note': notes.split(' | ').map(n => literal(n, 'nl')),
    });
    add(scan, { a: 'schema:ImageObject', 'schema:width': typed(width, 'integer'), 'schema:height': typed(height, 'integer'), 'dcterms:rights': RIGHTS[rights] });
    const [note, translation] = captions.get(plate) || [];
    if (note) annotate(`:${plate}-note`, 'http://iiif.io/api/presentation/3#supplementing', scan, [[note, 'fr', ':transcribing'], [translation, 'en', ':translating']], 'Handwritten note');
  }
  add(':certainty', { a: 'rdf:Property', 'rdfs:label': literal('certainty', 'en'), 'rdfs:comment': literal('How sure it is that the photograph shows the place or subject.', 'en'), 'rdfs:range': 'skos:Concept' });
  for (const level in CERTAINTY) add(`:${level}`, { a: 'skos:Concept', 'skos:prefLabel': literal(level, 'en'), 'skos:definition': literal(CERTAINTY[level], 'en') });
  for (const [purpose, title] of [[':transcribing', 'transcribing'], [':translating', 'translating']]) add(purpose, { a: 'oa:Motivation', 'rdfs:label': literal(title, 'en') });

  const turtle = await new Promise((done, fail) => writer.end((error, result) => (error ? fail(error) : done(result))));
  fs.writeFileSync(path.join(dir, `${name}.ttl`), turtle);
  console.log(`${items.length} images, ${new Set(items.map(i => (printsOf.get(i.label.none[0]) || [i.label.none[0]])[0])).size} photographs`);
}

main().catch(error => {
  console.error(`make-linked-data: ${error.message}`);
  process.exitCode = 1;
});
