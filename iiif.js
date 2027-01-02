// Reads the image, title and rights from a IIIF Presentation manifest, version 2 or 3.
(function (root) {
  'use strict';

  const UGENT = id => `https://libcatalog.ugent.be/view/iiif/presentation/32RUG_INST/${id}/manifest?iiifVersion=3`;
  const COLOR_LAYER = 'https://github.com/ugent-library/iiif-stereoviewer#color-layer';
  const SIMILAR = 'https://github.com/ugent-library/iiif-stereoviewer#similar';
  const SUBJECT = 'https://github.com/ugent-library/iiif-stereoviewer#subject';
  const REVERSED = 'https://github.com/ugent-library/iiif-stereoviewer#reversed';
  const PEOPLE = 'https://github.com/ugent-library/iiif-stereoviewer#people';
  const TWIN = 'https://github.com/ugent-library/iiif-stereoviewer#twin';
  const MAP = 'https://github.com/ugent-library/iiif-stereoviewer#map';
  const CLOSED = 'https://github.com/ugent-library/iiif-stereoviewer#closed';
  const list = v => v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
  const idOf = v => typeof v === 'string' ? v : v && (v.id || v['@id']);

  // First text of a language map (version 3) or a plain or tagged string (version 2).
  function text(value) {
    const v = list(value)[0];
    if (v === undefined) return '';
    if (typeof v !== 'object') return String(v);
    if (v['@value'] !== undefined) return String(v['@value']);
    return list(Object.values(v)[0]).join('\n');
  }

  // Labels with their values per language: [{ label, values: [{ lang, text }] }].
  function parseMetadata(metadata) {
    return list(metadata).map(({ label, value }) => ({
      label: text(label).trim(),
      values: value && typeof value === 'object' && !Array.isArray(value) && value['@value'] === undefined
        ? Object.entries(value).map(([lang, v]) => ({ lang: lang === 'none' ? '' : lang, text: list(v).join('\n') }))
        : [{ lang: '', text: text(value) }],
    }));
  }

  // Texts in the image, in the same form, with their region in percent of the image.
  function parseAnnotations(pages) {
    return list(pages).flatMap(page => list(page.items)).map(a => {
      const region = String(idOf(a.target) || '').match(/#xywh=pct:([\d.]+),([\d.]+),([\d.]+),([\d.]+)$/);
      return {
        label: text(a.label).trim(),
        values: list(a.body).map(b => ({ lang: b.language || '', text: String(b.value || '') })),
        region: region && region.slice(1).map(Number),
      };
    });
  }

  // The first point of a navPlace, with its name, note and links. On the map of the collection
  // it has a second position, exact or within a number of meters.
  function parsePlace(collection, url) {
    const feature = list(collection && collection.features).find(f => f.geometry && f.geometry.type === 'Point');
    if (!feature) return null;
    const point = list(feature.geometry.coordinates).slice(0, 2).map(Number), about = feature.properties || {};
    if (point.length < 2 || !point.every(Number.isFinite)) return null;
    const map = list(about.map).map(Number);
    return {
      point,
      map: map.length === 2 && map.every(Number.isFinite) ? map : null,
      within: Number(about.within) || 0,
      area: text(about.area).trim(),
      name: text(about.label).trim(),
      note: text(about.summary).trim(),
      certainty: text(about.certainty),
      infobox: parseInfobox(about.infobox, url),
      links: list(about.homepage).map(h => ({ url: webLink(h), label: text(h.label).trim() || idOf(h) })).filter(l => l.url),
    };
  }

  // Facts about the place, collected by make-infoboxes.
  function parseInfobox(box, url) {
    if (!box || typeof box !== 'object') return null;
    const photo = box.photo && { ...box.photo, file: webLink(new URL(box.photo.file, url).href), page: webLink(box.photo.page), licenseUrl: webLink(box.photo.licenseUrl) };
    return { ...box, photo, heritage: list(box.heritage), articles: list(box.articles).filter(a => webLink(a.url)), links: list(box.links).filter(l => webLink(l.url)) };
  }

  function webLink(...candidates) {
    return candidates.map(idOf).find(v => /^https?:\/\//.test(v)) || null;
  }

  function imageUrl(canvas, maxWidth) {
    const body = canvas.items
      ? canvas.items[0].items[0].body
      : canvas.images[0].resource;
    const image = list(body.items || body)[0];
    const service = list(image.service)[0];
    if (!service) return idOf(image);
    const kind = [service.type, service['@context'], ...list(service.profile)].filter(v => typeof v === 'string').join(' ');
    const size = /ImageService3|image\/3/.test(kind) ? 'max' : 'full';
    const width = image.width || canvas.width;
    const scales = !/level0/.test(kind);
    return `${idOf(service).replace(/\/$/, '')}/full/${scales && width > maxWidth ? `${maxWidth},` : size}/0/default.jpg`;
  }

  // The number of a Ghent University Library image is enough, others need the full address.
  const manifestUrl = ref => /^\d+$/.test(ref) ? UGENT(ref) : ref;

  function parse(manifest, url, page, maxWidth) {
    const canvases = manifest.items || (manifest.sequences && manifest.sequences[0].canvases) || [];
    const canvas = canvases[page - 1];
    if (!canvas) throw new Error(`the manifest has no page ${page}`);
    const statement = manifest.requiredStatement;
    const alma = url.match(/^(https:\/\/[^/]+)\/view\/iiif\/presentation\/([^/]+\/\d+)\//);
    return {
      image: imageUrl(canvas, maxWidth),
      title: text(manifest.label).trim(),
      rights: text(statement ? statement.value : manifest.attribution).trim(),
      license: webLink(manifest.rights, list(manifest.license)[0]),
      link: webLink(list(manifest.homepage)[0], list(manifest.related)[0],
        alma && `${alma[1]}/view/UniversalViewer/${alma[2]}`, url),
    };
  }

  // The images of a collection, version 2 or 3. Nested collections are left out.
  // Relative thumbnail addresses are resolved against the address of the collection.
  function parseCollection(collection, url) {
    const items = collection.items || collection.manifests || collection.members;
    if (!Array.isArray(items)) throw new Error('this is not a IIIF collection');
    return {
      title: text(collection.label).trim(),
      summary: text(collection.summary || collection.description).trim(),
      pages: list(collection.homepage).map(h => ({ url: webLink(new URL(idOf(h), url).href), label: text(h.label).trim() || 'About' })).filter(p => p.url),
      map: list(collection.seeAlso).filter(s => s.profile === MAP).map(s => webLink(new URL(idOf(s), url).href))[0] || null,
      closed: list(collection.service).some(s => s.profile === CLOSED),
      items: items.filter(i => /Manifest$/.test(i.type || i['@type'])).map(i => ({
        id: idOf(i),
        label: text(i.label).trim(),
        kind: text(i.summary || i.description).trim(),
        metadata: [...parseMetadata(i.metadata), ...parseAnnotations(i.annotations)],
        place: parsePlace(i.navPlace, url),
        color: list(i.seeAlso).filter(s => s.profile === COLOR_LAYER).map(s => webLink(new URL(idOf(s), url).href))[0] || null,
        reversed: list(i.service).some(s => s.profile === REVERSED),
        people: list(i.service).some(s => s.profile === PEOPLE),
        twins: list(i.seeAlso).filter(s => s.profile === TWIN).map(idOf),
        similar: list(i.seeAlso).filter(s => s.profile === SIMILAR).map(idOf),
        subjects: list(i.seeAlso).filter(s => s.profile === SUBJECT).map(s => ({ name: text(s.label).trim(), probably: !!s.probably, infobox: parseInfobox(s.infobox, url) })),
        thumbnail: i.thumbnail ? webLink(new URL(idOf(list(i.thumbnail)[0]), url).href) : null,
      })),
    };
  }

  // Short form of a manifest address, the reverse of manifestUrl.
  function shortRef(url) {
    const id = (url.match(/\/32RUG_INST\/(\d+)\/manifest/) || [])[1];
    return id && manifestUrl(id) === url ? id : url;
  }

  const api = { manifestUrl, shortRef, parse, parseCollection };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Iiif = api;
})(this);
