'use strict';

const DATA = 'https://ugent-library.github.io/iiif-stereoviewer/collections/china.ttl';
const LIMIT = 1000;
const PREFIXES = {
  '': `${DATA}#`,
  schema: 'https://schema.org/',
  oa: 'http://www.w3.org/ns/oa#',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  dcterms: 'http://purl.org/dc/terms/',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  wd: 'http://www.wikidata.org/entity/',
  wdt: 'http://www.wikidata.org/prop/direct/',
};
const EXAMPLES = [
  ['Handwritten notes with another meaning in the catalogue', `SELECT ?plate (GROUP_CONCAT(?words; SEPARATOR = " / ") AS ?catalogue) ?handwriting ?record WHERE {
  ?annotation oa:motivatedBy oa:editing ;
    :difference :meaning ;
    oa:hasBody/rdf:value ?handwriting ;
    oa:hasTarget ?strip, ?note .
  ?strip dcterms:isPartOf ?scan .
  ?plate schema:image ?scan .
  ?note oa:hasSource ?record ;
    oa:hasSelector/oa:exact ?words .
}
GROUP BY ?plate ?handwriting ?record
ORDER BY ?plate`],
  ['Texts in the photographs, with a translation', `SELECT ?print ?text ?translation WHERE {
  ?annotation oa:hasTarget ?region ;
    oa:hasBody ?original, ?translated .
  ?original oa:hasPurpose :transcribing ; rdf:value ?text .
  ?translated oa:hasPurpose :translating ; rdf:value ?translation .
  FILTER (LANG(?text) = "zh-hant")
  ?region dcterms:isPartOf ?scan .
  ?print schema:image ?scan .
}
ORDER BY ?print
LIMIT 100`],
  ['Images without a description', `# Only images in the viewer have a page.
SELECT ?image WHERE {
  ?image schema:mainEntityOfPage ?page ; schema:image ?scan .
  FILTER NOT EXISTS { ?annotation oa:hasTarget ?scan ; oa:motivatedBy oa:describing }
}
ORDER BY ?image`],
  ['Images that are not on the map', `# Without a place, or with a place outside Wuhan.
SELECT ?image ?place WHERE {
  ?image schema:mainEntityOfPage ?page ; schema:exampleOfWork ?photograph .
  OPTIONAL {
    ?photograph schema:contentLocation ?location .
    ?location schema:name ?place ; schema:geo ?point .
    ?point schema:latitude ?latitude ; schema:longitude ?longitude .
  }
  FILTER (!BOUND(?place) || ?latitude < 30.5 || ?latitude > 30.7 || ?longitude < 114.2 || ?longitude > 114.4)
}
ORDER BY ?image`],
  ['Photographs with a rickshaw', `SELECT ?photograph ?place WHERE {
  ?photograph schema:about ?subject .
  ?subject rdfs:label "Rickshaw"@en .
  OPTIONAL { ?photograph schema:contentLocation/schema:name ?place }
}
ORDER BY ?photograph`],
  ['Number of photographs for each subject', `SELECT ?subject ?name (COUNT(?photograph) AS ?photographs) WHERE {
  ?photograph a schema:Photograph ; schema:about ?subject .
  ?subject rdfs:label ?name .
}
GROUP BY ?subject ?name
ORDER BY DESC(?photographs) ?name`],
  ['Places, and how certain they are', `SELECT ?place ?certainty (COUNT(?photograph) AS ?photographs) WHERE {
  ?annotation oa:hasTarget ?photograph ;
    oa:hasBody ?location ;
    :certainty/skos:prefLabel ?certainty .
  ?location a schema:Place ; schema:name ?place .
}
GROUP BY ?place ?certainty
ORDER BY DESC(?photographs) ?place`],
  ['What Wikidata knows about the places', `# This query also asks query.wikidata.org.
SELECT ?name ?item ?chinese (YEAR(?built) AS ?year) ?protection WHERE {
  ?place a schema:Place ; schema:name ?name ; schema:sameAs ?item .
  SERVICE <https://query.wikidata.org/sparql> {
    ?item rdfs:label ?chinese .
    FILTER (LANG(?chinese) = "zh")
    OPTIONAL { ?item wdt:P571 ?built }
    OPTIONAL {
      ?item wdt:P1435/rdfs:label ?protection .
      FILTER (LANG(?protection) = "en")
    }
  }
}
ORDER BY ?name`],
];

const $ = id => document.getElementById(id);
const engine = new Comunica.QueryEngine();
let data, links, running;

const withPrefixes = body => `${Object.entries(PREFIXES).filter(([p]) => new RegExp(`(^|[^\\w<:])${p}:\\w`, 'm').test(body)).map(([p, iri]) => `PREFIX ${p}: <${iri}>`).join('\n')}\n\n${body}`;

async function load() {
  const [value, library] = await Promise.all(['china.ttl', 'china-library.tsv'].map(async file => {
    const response = await fetch(file);
    if (!response.ok) throw new Error(`The metadata could not be loaded (${response.status})`);
    return response.text();
  }));
  // The viewer opens only the images of the collection, for the other plates there is the catalogue.
  const shown = new Set(library.split('\n').map(line => line.split('\t')[0]));
  links = new Map([...value.matchAll(/^:(BIB\.\w+\.\d+) a schema:VisualArtwork;[^]*?schema:sameAs <([^>]+)>;\s*schema:subjectOf <([^>]+)>/gm)]
    .map(([, image, record, manifest]) => [image, shown.has(image) ? { picture: `china/${image}.jpg`, url: `../?manifest=${encodeURIComponent(Iiif.shortRef(manifest))}` } : { url: record }]));
  return { type: 'serialized', value, mediaType: 'text/turtle', baseIRI: DATA };
}

function shorten(iri) {
  const [prefix, base] = Object.entries(PREFIXES).find(([, b]) => iri.startsWith(b)) || [];
  return base ? `${prefix}:${iri.slice(base.length)}` : iri;
}

function showTerm(cell, term) {
  if (!term) return;
  if (term.termType !== 'NamedNode') {
    cell.textContent = term.value;
    if (term.language) cell.lang = term.language;
    return;
  }
  const [, image] = term.value.match(/^[^#]*china\.ttl#(?:photograph-)?(BIB\.\w+\.\d+)$/) || [];
  const known = links.get(image);
  if (!known && !/^https?:/.test(term.value)) {
    cell.textContent = term.value;
    return;
  }
  const link = Object.assign(document.createElement('a'), { href: known ? known.url : term.value });
  if (known && known.picture) link.append(Object.assign(document.createElement('img'), { loading: 'lazy', alt: '', src: known.picture }));
  link.append(image || shorten(term.value));
  cell.append(link);
}

function addRow(tag, values, fill) {
  const row = $('results').insertRow();
  for (const value of values) {
    const cell = document.createElement(tag);
    row.append(cell);
    fill(cell, value);
  }
}

async function run() {
  if (running) running.stop();
  const job = running = { stop() { this.stopped = true; if (this.stream) this.stream.destroy(); this.end(); } };
  const ended = new Promise(done => { job.end = done; });
  const query = $('query').value;
  const say = (text, error) => { $('status').textContent = text; $('status').classList.toggle('error', !!error); };
  history.replaceState(null, '', `#${encodeURIComponent(query)}`);
  $('results').replaceChildren();
  $('stop').disabled = false;
  say('Searching ...');
  let count = 0;
  try {
    data = data || load();
    const source = await data.catch(error => { data = null; throw error; });
    const result = await engine.query(query, { sources: [source], baseIRI: DATA });
    if (job.stopped) return;
    if (result.resultType === 'void') throw new Error('The metadata can only be read');
    if (result.resultType === 'boolean') return say(await result.execute() ? 'Yes' : 'No');
    const stream = job.stream = await result.execute();
    if (job.stopped) return stream.destroy();
    const names = result.resultType === 'quads' ? ['subject', 'predicate', 'object'] : (await result.metadata()).variables.map(v => (v.variable || v).value);
    if (job.stopped) return;
    addRow('th', names, (cell, name) => { cell.textContent = name; });
    await new Promise((done, fail) => {
      ended.then(done);
      stream.on('error', fail);
      stream.on('end', done);
      stream.on('data', item => {
        if (job.stopped || count === LIMIT) return;
        addRow('td', names, (cell, name) => showTerm(cell, item.get ? item.get(name) : item[name]));
        say(`${++count} results ...`);
        if (count === LIMIT) { job.full = true; stream.destroy(); done(); }
      });
    });
    if (!job.stopped) say(job.full ? `The first ${LIMIT} results` : `${count} result${count === 1 ? '' : 's'}`);
  } catch (error) {
    if (!job.stopped) say(error.message, true);
  } finally {
    if (running === job) {
      if (job.stopped) say(`Stopped after ${count} result${count === 1 ? '' : 's'}`);
      running = null;
      $('stop').disabled = true;
    }
  }
}

$('examples').append(...EXAMPLES.map(([title], i) => new Option(title, i)));
$('examples').addEventListener('change', () => { $('query').value = withPrefixes(EXAMPLES[$('examples').value][1]); run(); });
$('run').addEventListener('click', run);
$('stop').addEventListener('click', () => running && running.stop());
$('query').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });

// A link with a query shows it, but does not run it.
try {
  $('query').value = decodeURIComponent(location.hash.slice(1));
} catch {}
if ($('query').value) $('examples').selectedIndex = -1;
else $('query').value = withPrefixes(EXAMPLES[0][1]);
