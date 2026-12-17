import { parseLibParts, parseFlatParts } from './svg-convert.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

function el(tag) {
	return document.createElementNS(SVG_NS, tag);
}

function setHref(node, href) {
	node.setAttribute('href', href);
	node.setAttributeNS(XLINK_NS, 'xlink:href', href);
}

function stamp(node, href, layer) {
	node.setAttribute('data-part-href', href);
	if (layer?.hit) node.setAttribute('pointer-events', 'all');
	return node;
}

class BaseSource {
	constructor(layout, canvas, image) {
		this.layout = layout || {};
		this.image = image || {};
		this.canvas = canvas || this.layout.canvas || { width: 400, height: 600 };
		this.parts = this.layout.parts || {};
		this.elements = this.image.elements || {};
		this.bindings = this.layout.bindings || {};
		this.kind = this.image.source?.kind || 'svg-defs';
	}

	has(href) {
		return typeof href === 'string' && href.startsWith('#')
			&& Object.prototype.hasOwnProperty.call(this.elements, href);
	}

	boxOf(href) {
		const e = this.elements[href];
		if (!e) return [0, 0, 0, 0];
		return e.box || this.parts[href]?.place || [0, 0, 0, 0];
	}

	bindingOf(layerId) {
		return this.bindings[layerId] || null;
	}

	mount() {}
}

//-- SVG defs 形态
export class SvgDefsSource extends BaseSource {
	constructor(svgText, layout, selector, image) {
		super(layout, undefined, image);
		this.svgText = svgText;
		this.selector = selector || this.image.defsSelector || 'defs';
		this.ids = new Set(Object.keys(parseLibParts(svgText)));
	}

	has(href) {
		return typeof href === 'string' && href.startsWith('#') && this.ids.has(href.slice(1));
	}

	mount(stage) {
		const doc = new DOMParser().parseFromString(this.svgText, 'image/svg+xml');
		if (doc.querySelector('parsererror')) throw new Error('character.svg 解析失败');
		const srcDefs = doc.querySelector(this.selector);
		if (!srcDefs) throw new Error('character.svg 中未找到 <defs> 素材库');
		stage.appendChild(document.importNode(srcDefs, true));
	}

	createNode(layer, href) {
		const use = el('use');
		setHref(use, href);
		return stamp(use, href, layer);
	}

	apply(node, href) {
		setHref(node, href);
		node.setAttribute('data-part-href', href);
	}
}

//-- 平铺 SVG 形态
export class SvgFlatSource extends BaseSource {
	constructor(flatText, layout, image) {
		super(layout, undefined, image);
		this.flatText = flatText;
		this.raw = parseFlatParts(flatText);
	}

	has(href) {
		return typeof href === 'string' && href.startsWith('#') && Object.prototype.hasOwnProperty.call(this.raw, href.slice(1));
	}

	_materialize(href, visible) {
		const g = el('g');
		g.setAttribute('data-part', href);
		g.setAttribute('visibility', visible ? 'visible' : 'hidden');
		g.innerHTML = this.raw[href.slice(1)]?.inner || '';
		return g;
	}

	createNode(layer, href) {
		if (layer.variants) {
			const wrap = el('g');
			wrap.setAttribute('data-flat-group', '1');
			wrap._variants = new Map();
			for (const [name, variantHref] of Object.entries(layer.variants)) {
				if (!this.has(variantHref)) continue;
				const child = this._materialize(variantHref, variantHref === href);
				child.setAttribute('data-variant', name);
				wrap.appendChild(child);
				wrap._variants.set(variantHref, child);
			}
			return stamp(wrap, href, layer);
		}
		return stamp(this._materialize(href, true), href, layer);
	}

	apply(node, href) {
		if (node.getAttribute('data-flat-group')) {
			for (const [key, child] of node._variants || []) {
				child.setAttribute('visibility', key === href ? 'visible' : 'hidden');
			}
		}
		node.setAttribute('data-part-href', href);
	}
}

//-- PNG 图集形态
export class PngAtlasSource extends BaseSource {
	constructor(assetBase, layout, canvas, image) {
		super(layout, canvas, image);
		const src = this.image.source || {};
		this.atlas = src.atlas || { width: 1024, height: 1024, scale: 2 };
		this.defaultFile = src.file || 'character.png';
		this.assetBase = typeof assetBase === 'string' ? assetBase : (assetBase?.href || '');
		this.urls = new Map();
	}

	_urlOf(file) {
		if (!this.urls.has(file)) this.urls.set(file, new URL(file, this.assetBase).href);
		return this.urls.get(file);
	}

	_materialOf(node, href) {
		const e = this.elements[href] || {};
		const file = e.path || this.defaultFile;
		const size = e.atlas
			|| (Array.isArray(e.size) ? { width: e.size[0], height: e.size[1] } : null)
			|| this.atlas;
		return {
			file,
			url: this._urlOf(file),
			width: Number(size.width) || this.atlas.width || 1024,
			height: Number(size.height) || this.atlas.height || 1024,
			hasBox: Array.isArray(e.box) && e.box.length === 4
		};
	}

	has(href) {
		const e = this.elements[href];
		const place = this.parts[href]?.place;
		return !!e && Array.isArray(place) && place.length === 4;
	}

	_placeOf(href) {
		return this.parts[href]?.place
			|| [0, 0, this.canvas.width || 400, this.canvas.height || 600];
	}

	createNode(layer, href) {
		const svg = el('svg');
		svg.setAttribute('preserveAspectRatio', 'none');
		svg.setAttribute('overflow', 'hidden');
		const img = el('image');
		img.setAttribute('x', '0');
		img.setAttribute('y', '0');
		img.setAttribute('preserveAspectRatio', 'none');
		svg.appendChild(img);
		svg._soppImage = img;
		stamp(svg, href, layer);
		this.apply(svg, href);
		return svg;
	}

	apply(node, href) {
		const e = this.elements[href] || {};
		const [x, y, w, h] = this._placeOf(href);
		const mat = this._materialOf(node, href);
		const img = node._soppImage || node.querySelector?.('image');
		if (img) setHref(img, mat.url);
		node.setAttribute('x', String(x));
		node.setAttribute('y', String(y));
		node.setAttribute('width', String(Math.max(1, w)));
		node.setAttribute('height', String(Math.max(1, h)));
		if (mat.hasBox) {
			const [bx, by, bw, bh] = e.box;
			node.setAttribute('viewBox', `${bx} ${by} ${Math.max(1, bw)} ${Math.max(1, bh)}`);
			if (img) {
				img.setAttribute('width', String(mat.width));
				img.setAttribute('height', String(mat.height));
			}
		} else {
			node.removeAttribute('viewBox');
			if (img) {
				img.setAttribute('width', String(Math.max(1, w)));
				img.setAttribute('height', String(Math.max(1, h)));
			}
		}
		node.setAttribute('data-part-href', href);
	}
}

export function createAssetSource({ image, layout, svgText, flatText, assetBase, canvas } = {}) {
	const kind = image?.source?.kind || 'svg-defs';
	if (kind === 'svg-defs') {
		if (!svgText) throw new Error('[SOPP] svg-defs 模式需要 character.svg 文本');
		return new SvgDefsSource(svgText, layout, undefined, image);
	}
	if (kind === 'svg-flat') {
		if (!flatText) throw new Error('[SOPP] svg-flat 模式需要平铺 SVG 文本');
		return new SvgFlatSource(flatText, layout, image);
	}
	if (kind === 'png-atlas') {
		return new PngAtlasSource(assetBase, layout, canvas, image);
	}
	throw new Error(`[SOPP] 未知的素材源类型：${kind}`);
}