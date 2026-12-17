//--此文件需要用于转换素材。请保留。

const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';

const escAttr = (s) => String(s)
	.replace(/&/g, '&amp;')
	.replace(/"/g, '&quot;')
	.replace(/</g, '&lt;')
	.replace(/>/g, '&gt;');

const unescAttr = (s) => String(s)
	.replace(/&quot;/g, '"')
	.replace(/&lt;/g, '<')
	.replace(/&gt;/g, '>')
	.replace(/&amp;/g, '&');

function attrOf(tagAttrs, name) {
	const m = tagAttrs.match(new RegExp(`\\b${name}="([^"]*)"`));
	return m ? unescAttr(m[1]) : null;
}

function stripComments(xml) {
	return xml.replace(/<!--[\s\S]*?-->/g, '');
}

function normalizeSelfClosing(xml) {
	return xml.replace(/<g\b([^>]*?)\s*\/>/g, '<g$1></g>');
}

export function parseLibParts(svgText) {
	const defs = stripComments(svgText).match(/<defs>([\s\S]*?)<\/defs>/i);
	if (!defs) throw new Error('素材库 SVG 中找不到 <defs>');
	const body = normalizeSelfClosing(defs[1]);
	const parts = Object.create(null);
	const re = /<g\b([^>]*)>([\s\S]*?)<\/g>/g;
	let m;
	while ((m = re.exec(body))) {
		const id = attrOf(m[1], 'id');
		if (!id) continue;
		parts[id] = { inner: m[2].trim(), attrs: m[1].trim() };
	}
	if (!Object.keys(parts).length) throw new Error('<defs> 中没有可用的 <g id> 素材');
	return parts;
}

export function parseFlatParts(flatText) {
	const body = normalizeSelfClosing(stripComments(flatText));
	const parts = Object.create(null);
	const re = /<g\b([^>]*\bdata-part="[^"]+"[^>]*)>([\s\S]*?)<\/g>/g;
	let m;
	while ((m = re.exec(body))) {
		const href = attrOf(m[1], 'data-part');
		if (!href || !href.startsWith('#')) continue;
		const id = href.slice(1);
		if (!parts[id]) parts[id] = { inner: m[2].trim(), attrs: m[1].trim() };
	}
	if (!Object.keys(parts).length) throw new Error('平铺 SVG 中找不到 data-part 素材块');
	return parts;
}

export function parseFlatLayers(flatText) {
	const out = [];
	const re = /<g\b([^>]*\bdata-layer="[^"]+"[^>]*)>/g;
	const clean = stripComments(flatText);
	let m;
	while ((m = re.exec(clean))) {
		const a = m[1];
		const variantsRaw = attrOf(a, 'data-variants');
		let variants = null;
		if (variantsRaw) {
			try { variants = JSON.parse(variantsRaw); } catch { /* drop */ }
		}
		out.push({
			id: attrOf(a, 'data-layer'),
			order: Number(attrOf(a, 'data-order') || out.length),
			part: attrOf(a, 'data-part'),
			variants,
			default: attrOf(a, 'data-default'),
			anchor: attrOf(a, 'data-anchor'),
			hit: attrOf(a, 'data-hit'),
			transform: attrOf(a, 'transform') || ''
		});
	}
	out.sort((x, y) => x.order - y.order);
	return out;
}

export function libToFlat(svgText, image, opt = {}) {
	if (!image?.layers?.length) {
		throw new Error('libToFlat 需要 image.json 的 layers 来决定平铺层序');
	}
	const parts = parseLibParts(svgText);
	const canvas = image.canvas || { width: 400, height: 600, viewBox: '0 0 400 600' };
	const bg = opt.background || '#eef1f6';

	const blocks = image.layers.map((layer, i) => {
		const meta = [
			`id="layer-${escAttr(layer.id)}"`,
			`data-layer="${escAttr(layer.id)}"`,
			`data-order="${i}"`,
			layer.default ? `data-default="${escAttr(layer.default)}"` : '',
			`transform="${escAttr(layer.transform || '')}"`
		].filter(Boolean).join(' ');

		const id = layer.part.slice(1);
		const p = parts[id];
		if (!p) throw new Error(`层 ${layer.id} 引用了不存在的素材 ${layer.part}`);
		return `  <g ${meta} data-part="${escAttr(layer.part)}">\n${indent(p.inner, 4)}\n  </g>`;
	});

	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<!-- flat / editable：无 defs、无 use，每块都是真实可编辑路径；由 svg-convert.js 生成 -->`,
		`${SVG_OPEN} width="${canvas.width}" height="${canvas.height}" viewBox="${canvas.viewBox}">`,
		`  <rect id="__bg" width="${canvas.width}" height="${canvas.height}" fill="${bg}"/>`,
		'  <g id="__stage">',
		blocks.join('\n'),
		'  </g>',
		'</svg>',
		''
	].join('\n');
}

function indent(text, n) {
	const pad = ' '.repeat(n);
	return String(text).split('\n').map((l) => pad + l).join('\n');
}

export function flatToLib(flatText, meta = {}) {
	const parts = parseFlatParts(flatText);
	const layers = parseFlatLayers(flatText);

	const rootAttrs = (stripComments(flatText).match(/<svg\b([^>]*)>/i) || [, ''])[1];
	const viewBox = meta.viewBox || attrOf(rootAttrs, 'viewBox') || '0 0 400 600';
	const [, , w, h] = viewBox.split(/\s+/).map(Number);
	const width = meta.width || w || 400;
	const height = meta.height || h || 600;
	const bg = meta.background || '#eef1f6';

	const defs = Object.entries(parts).map(([id, p]) => {
		const inner = p.inner ? `\n${indent(p.inner, 4)}\n  ` : '';
		const keep = (p.attrs || '')
			.replace(/\bdata-part="[^"]*"/g, '')
			.replace(/\bdata-variant="[^"]*"/g, '')
			.replace(/\bvisibility="[^"]*"/g, '')
			.replace(/\bid="[^"]*"/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		return `  <g id="${escAttr(id)}"${keep ? ' ' + keep : ''}>${inner}</g>`;
	}).join('\n');

	const uses = layers.map((l) => {
		const href = l.variants
			? (l.variants[l.default] || Object.values(l.variants)[0])
			: l.part;
		if (!href) return '';
		const tf = l.transform ? ` transform="${escAttr(l.transform)}"` : '';
		return `    <use href="${escAttr(href)}" xlink:href="${escAttr(href)}"${tf}/>`;
	}).filter(Boolean).join('\n');

	const svg = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`${SVG_OPEN} width="${width}" height="${height}" viewBox="${viewBox}" id="sopp_svg_container">`,
		'  <defs>',
		defs,
		'  </defs>',
		'',
		`  <rect width="${width}" height="${height}" fill="${bg}"/>`,
		'  <g id="__sopp_preview">',
		uses,
		'  </g>',
		'</svg>',
		''
	].join('\n');

	return { svg, parts, layers };
}

export function roundTripIds(svgText) {
	return Object.keys(parseLibParts(svgText)).sort();
}