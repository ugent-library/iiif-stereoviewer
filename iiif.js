// Reads the image, title and rights from a IIIF Presentation manifest, version 2 or 3.
(function (root) {
  'use strict';

  const UGENT = id => `https://libcatalog.ugent.be/view/iiif/presentation/32RUG_INST/${id}/manifest?iiifVersion=3`;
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

  const api = { manifestUrl, parse };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Iiif = api;
})(this);
