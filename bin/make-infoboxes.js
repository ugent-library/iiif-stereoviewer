#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const USAGE = `Usage: make-infoboxes <collection.json>

Collect facts about the places of a collection from Wikidata, Wikipedia and
Wikimedia Commons. Reads <collection>-places.json:

  wikidata  number of the place in Wikidata
  related   the same for something else that tells about the place: its number, and
            in "how" what it has to do with the place
  about     summary, for places without an English article
  photo     name of a photograph on Commons to use, or false for none

Writes <collection>-infoboxes.json, and the photographs in <collection>-commons/.
Photographs that exist are kept. Run make-collection again to add them to the
collection.
`;

const AGENT = 'infobox-fetcher/1.0', WIDTH = 480, LANGUAGES = { en: 'English', zh: 'Chinese' };
const sleep = seconds => new Promise(done => setTimeout(done, seconds * 1000));

// The servers ask to come back later when they are busy.
async function get(url) {
  for (let turn = 0; turn < 5; turn++) {
    await sleep(1);
    const response = await fetch(url, { headers: { 'User-Agent': AGENT } });
    if (response.ok) return response;
    if (response.status !== 429 && response.status < 500) throw new Error(`${url}: ${response.status}`);
    await sleep(Math.min(Number(response.headers.get('retry-after')) || 5 * (turn + 1), 60));
  }
  throw new Error(`${url}: too busy, try again later`);
}

async function ask(host, parameters) {
  const reply = await (await get(`https://${host}/w/api.php?${new URLSearchParams({ format: 'json', formatversion: 2, ...parameters })}`)).json();
  if (reply.error) throw new Error(`${host}: ${reply.error.info}`);
  return reply;
}

const plain = html => (html || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
const values = (item, property) => (item.claims[property] || []).filter(c => c.rank !== 'deprecated' && c.mainsnak.datavalue).map(c => c.mainsnak.datavalue.value);
const label = (item, ...languages) => languages.map(l => item.labels[l]).filter(Boolean).map(l => l.value)[0] || '';

async function main() {
  const [collection] = process.argv.slice(2);
  if (!collection) throw new Error(`wrong arguments\n\n${USAGE}`);
  const { dir, name } = path.parse(collection), beside = suffix => path.join(dir, name + suffix);
  const places = JSON.parse(fs.readFileSync(beside('-places.json'), 'utf8')).map(p => ({ ...p, id: p.wikidata || (p.related && p.related.wikidata) })).filter(p => p.id);
  const entities = async (ids, props) => Object.assign({}, ...await Promise.all(Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ask('www.wikidata.org', {
    action: 'wbgetentities', ids: ids.slice(i * 50, i * 50 + 50).join('|'), props, languages: 'en|zh|zh-hans|zh-hant',
  }).then(r => r.entities))));

  const items = await entities([...new Set(places.map(p => p.id))], 'labels|descriptions|claims|sitelinks');
  const heritage = await entities([...new Set(Object.values(items).flatMap(i => values(i, 'P1435')).map(v => v.id))], 'labels');

  const photos = new Map(places.map(p => [p.id, p.photo === undefined ? values(items[p.id], 'P18')[0] : p.photo]).filter(([, file]) => file));
  const pages = photos.size ? (await ask('commons.wikimedia.org', {
    action: 'query', titles: [...photos.values()].map(f => `File:${f}`).join('|'), prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: WIDTH,
  })).query.pages : [];
  const titles = places.map(p => items[p.id].sitelinks.enwiki).filter(Boolean).map(s => s.title);
  const extracts = titles.length ? (await ask('en.wikipedia.org', {
    action: 'query', titles: titles.join('|'), prop: 'extracts', exintro: 1, explaintext: 1, exsentences: 2, exlimit: 20,
  })).query.pages : [];

  const commons = beside('-commons'), boxes = {};
  fs.mkdirSync(commons, { recursive: true });
  for (const { id, about, related } of places) {
    const item = items[id], articles = Object.keys(LANGUAGES).filter(l => item.sitelinks[`${l}wiki`]).map(l => ({
      language: LANGUAGES[l], url: `https://${l}.wikipedia.org/wiki/${encodeURIComponent(item.sitelinks[`${l}wiki`].title.replace(/ /g, '_'))}`,
    }));
    const box = { id, name: label(item, 'en'), chinese: label(item, 'zh', 'zh-hant', 'zh-hans') };
    if (related) box.how = related.how;
    const built = values(item, 'P571').map(v => v.time && v.precision >= 9 && Number(v.time.slice(1, 5))).filter(Boolean)[0];
    if (built) box.since = built;
    const listed = [...new Set(values(item, 'P1435').map(v => label(heritage[v.id], 'en')).filter(Boolean))];
    if (listed.length) box.heritage = listed;
    const extract = item.sitelinks.enwiki && extracts.find(p => p.title === item.sitelinks.enwiki.title);
    box.text = about || plain(extract && extract.extract).replace(/ ?\([^()]*[\u3400-\u9fff][^()]*\)/g, '');
    if (articles.length) box.articles = articles;
    const page = photos.has(id) && pages.find(p => p.title.replace(/^File:/, '') === photos.get(id).replace(/_/g, ' '));
    if (page && page.imageinfo) {
      const [{ thumburl, descriptionurl, extmetadata: about = {} }] = page.imageinfo, value = key => plain((about[key] || {}).value);
      const file = path.join(commons, `${id}.jpg`);
      if (!fs.existsSync(file)) {
        const sharp = require('sharp');
        await sharp(Buffer.from(await (await get(thumburl)).arrayBuffer())).flatten({ background: '#fff' }).jpeg({ quality: 78, mozjpeg: true }).toFile(file);
      }
      const { width, height } = await require('sharp')(file).metadata();
      box.photo = {
        file: `${name}-commons/${id}.jpg`, width, height, page: descriptionurl, year: (value('DateTimeOriginal').match(/\b(1[89]|20)\d\d(s|\b)/) || [''])[0],
        by: value('Artist').replace(/^(Unknown author)+$/, '').replace(/^User:| Original uploader .*$/g, ''), license: value('LicenseShortName'), licenseUrl: (about.LicenseUrl || {}).value || '',
      };
    }
    boxes[id] = box;
  }
  fs.writeFileSync(beside('-infoboxes.json'), `${JSON.stringify(boxes, null, 1)}\n`);
  console.log(`${Object.keys(boxes).length} infoboxes, ${Object.values(boxes).filter(b => b.photo).length} with a photograph`);
}

main().catch(error => {
  console.error(`make-infoboxes: ${error.message}`);
  process.exitCode = 1;
});
