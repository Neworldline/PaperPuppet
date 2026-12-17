export const SOPP_CONTAINER_PREFIX = 'sopp_dialogue_container_'; //-- ID前缀，以免选择器撞车

const INLINE_TAGS = new Set(['b', 'i', 'u', 'sup', 'sub']);
const PAIRED_TAGS = new Set(['b', 'i', 'u', 'sup', 'sub', 'color', 'url', 'button']);
const ACTION_TAGS = new Set(['prev', 'next', 'close', 'hide']);
const CONTAINER_TAG = 'container';

const MAX_INPUT = 20000;
const MAX_DEPTH = 32;
const MAX_SLOTS = 8;

export const SOPP_DEFAULT_BUTTONS = Object.freeze({
	close: Object.freeze({ text: '关闭' }),
	hide: Object.freeze({ text: '隐藏' }),
	next: Object.freeze({ text: '下一步' }),
	prev: Object.freeze({ text: '上一步' })
});

//-- 禁止 ASCII 空白 / 控制符、CSS 选择器元字符、引号、尖括号、反斜杠与属性分隔符；
const BAD_ID_RE = /[\u0000-\u0020\u007f#.,:;!?()[\]{}<>"'`\\/|=+~*^$%&@]/u;
const BAD_COLOR_RE = /[\u0000-\u001f\u007f"'`;<>{}\\]/u;
const TOKEN_RE = /\[([^\]\n]{0,200})\]/g;

export function validateContainerId(id) {
	const s = String(id ?? '');
	if (!s) throw new Error('[SOPP] 容器 id 不能为空');
	if (BAD_ID_RE.test(s)) throw new Error(`[SOPP] 容器 id 含非法字符：${s}`);
	if ([...s].length > 128) throw new Error('[SOPP] 容器 id 超过 128 个字符');
	return s;
}

function unquote(v) {
	const s = String(v);
	if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"')
		|| (s[0] === "'" && s[s.length - 1] === "'"))) {
		return s.slice(1, -1);
	}
	return s;
}

function escapeHtml(s) {
	return String(s).replace(/[&<>"']/g, (c) => ({
		'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
	})[c]);
}

function stripTags(src) {
	return src.replace(TOKEN_RE, '');
}

function textOf(nodes) {
	let out = '';
	for (const n of nodes || []) {
		if (n.t === 'text') out += n.v;
		else if (n.t === 'img') out += '';
		else if (n.children) out += textOf(n.children);
	}
	return out;
}

function buttonsOf(opts) {
	return { ...SOPP_DEFAULT_BUTTONS, ...(opts?.buttons || {}) };
}

export function parseBBCode(input, opts = {}) {
	const src = String(input ?? '');
	const buttons = buttonsOf(opts);
	if (src.length > MAX_INPUT) return [{ t: 'text', v: stripTags(src) }];

	const root = { children: [] };
	const stack = [{ tag: null, node: root }];
	let slots = 0;
	const re = new RegExp(TOKEN_RE.source, 'g');
	let last = 0;
	let m;

	const top = () => stack[stack.length - 1].node;
	const addText = (s) => { if (s) top().children.push({ t: 'text', v: s }); };
	const addNode = (node) => { top().children.push(node); };

	const flatten = (frame) => {
		for (const c of frame.node.children || []) top().children.push(c);
	};

	while ((m = re.exec(src))) {
		addText(src.slice(last, m.index));
		last = re.lastIndex;
		const inside = m[1];
		const eq = inside.indexOf('=');
		const name = (eq < 0 ? inside : inside.slice(0, eq)).trim();
		const attr = eq < 0 ? '' : unquote(inside.slice(eq + 1));

		if (name.startsWith('/')) {
			const tag = name.slice(1).trim().toLowerCase();
			let idx = -1;
			for (let i = stack.length - 1; i > 0; i--) {
				if (stack[i].tag === tag) { idx = i; break; }
			}
			if (idx < 0) continue;
			while (stack.length - 1 > idx) flatten(stack.pop());
			const frame = stack.pop();
			if (frame.node.t === 'url' && frame.node.shorthand) {
				const href = textOf(frame.node.children);
				frame.node.href = href;
				frame.node.children = [{ t: 'text', v: href }];
			}
			addNode(frame.node);
			continue;
		}

		const tag = name.toLowerCase();
		if (!INLINE_TAGS.has(tag) && !PAIRED_TAGS.has(tag)
			&& !ACTION_TAGS.has(tag) && tag !== CONTAINER_TAG) continue;

		if (ACTION_TAGS.has(tag)) {
			if (slots++ < MAX_SLOTS) addNode({ t: 'action', a: tag });
			continue;
		}
		if (tag === CONTAINER_TAG) {
			const id = validateContainerId(attr);
			if (slots++ < MAX_SLOTS) {
				addNode({ t: 'container', id, children: [] });
			}
			continue;
		}

		if (stack.length - 1 >= MAX_DEPTH) continue; // 深度超限：删标签留文字

		if (tag === 'color') {
			if (!attr || BAD_COLOR_RE.test(attr)) continue; // 非法取值：删标签留文字
			stack.push({ tag: 'color', node: { t: 'color', v: attr, children: [] } });
			continue;
		}
		if (tag === 'url') {
			stack.push({
				tag: 'url',
				node: { t: 'url', href: attr, shorthand: !eq || attr === '', children: [] }
			});
			continue;
		}
		if (tag === 'button') {
			stack.push({ tag: 'button', node: { t: 'button', children: [] } });
			continue;
		}
		stack.push({ tag, node: { t: 'node', tag, children: [] } });
	}

	addText(src.slice(last));
	while (stack.length > 1) flatten(stack.pop()); // 未闭合：删标签留文字
	return root.children;
}

function buttonNodes(buttons, name) {
	const b = buttons[name] || SOPP_DEFAULT_BUTTONS[name] || { text: name };
	if (b && typeof b === 'object' && typeof b.path === 'string') {
		return [{ t: 'img', src: b.path }];
	}
	return [{ t: 'text', v: String(b?.text ?? name) }];
}

function toHtml(nodes, buttons) {
	let out = '';
	for (const n of nodes) {
		switch (n.t) {
			case 'text':
				out += escapeHtml(n.v);
				break;
			case 'img':
				out += `<img src="${escapeHtml(n.src)}" alt="">`;
				break;
			case 'node':
				out += `<${n.tag}>${toHtml(n.children, buttons)}</${n.tag}>`;
				break;
			case 'color':
				out += `<span style="color:${escapeHtml(n.v)}">${toHtml(n.children, buttons)}</span>`;
				break;
			case 'url':
				out += `<a href="${escapeHtml(n.href)}">${toHtml(n.children, buttons)}</a>`;
				break;
			case 'button':
				out += `<button type="button" class="sopp_dialogue_button">${toHtml(n.children, buttons)}</button>`;
				break;
			case 'container':
				out += `<span id="${escapeHtml(SOPP_CONTAINER_PREFIX + n.id)}" class="sopp_dialogue_container"></span>`;
				break;
			case 'action':
				out += `<button type="button" class="sopp_dialogue_button" data-sopp-action="${escapeHtml(n.a)}">`
					+ `${toHtml(buttonNodes(buttons, n.a), buttons)}</button>`;
				break;
			default:
				break;
		}
	}
	return out;
}

function toDom(nodes, buttons, doc) {
	const frag = doc.createDocumentFragment();
	for (const n of nodes) {
		if (n.t === 'text') { frag.appendChild(doc.createTextNode(n.v)); continue; }
		if (n.t === 'img') {
			const img = doc.createElement('img');
			img.setAttribute('src', n.src);
			img.setAttribute('alt', '');
			frag.appendChild(img);
			continue;
		}
		let el;
		switch (n.t) {
			case 'node': el = doc.createElement(n.tag); break;
			case 'color':
				el = doc.createElement('span');
				el.style.color = n.v;
				break;
			case 'url':
				el = doc.createElement('a');
				el.setAttribute('href', n.href);
				break;
			case 'button':
				el = doc.createElement('button');
				el.setAttribute('type', 'button');
				el.className = 'sopp_dialogue_button';
				break;
			case 'container':
				el = doc.createElement('span');
				el.setAttribute('id', SOPP_CONTAINER_PREFIX + n.id);
				el.className = 'sopp_dialogue_container';
				break;
			case 'action':
				el = doc.createElement('button');
				el.setAttribute('type', 'button');
				el.className = 'sopp_dialogue_button';
				el.setAttribute('data-sopp-action', n.a);
				el.appendChild(toDom(buttonNodes(buttons, n.a), buttons, doc));
				frag.appendChild(el);
				continue;
			default: break;
		}
		if (el) {
			if (n.children) el.appendChild(toDom(n.children, buttons, doc));
			frag.appendChild(el);
		}
	}
	return frag;
}

export function hasBBCode(text) {
	return /\[[^\]\n]{1,200}\]/.test(String(text ?? ''));
}

export function sopp_bbcode2html(bbcode, opts = {}) {
	return toHtml(parseBBCode(bbcode, opts), buttonsOf(opts));
}

export function renderBBCodeDom(bbcode, opts, doc) {
	return toDom(parseBBCode(bbcode, opts), buttonsOf(opts), doc);
}