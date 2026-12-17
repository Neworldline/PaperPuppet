
export class SegmentStore {
	constructor(onChange = () => {}) {
		this.map = new Map();
		this.onChange = onChange;
	}

	write(id, target, str) {
		const old = this.map.get(id);
		const touched = new Set([target]);
		if (old && old.target !== target) touched.add(old.target);
		this.map.set(id, { target, str });
		this.onChange([...touched]);
		return [...touched];
	}

	remove(id) {
		const old = this.map.get(id);
		if (!old) return [];
		this.map.delete(id);
		this.onChange([old.target]);
		return [old.target];
	}

	removePrefix(prefix) {
		const touched = new Set();
		for (const [id, seg] of [...this.map]) {
			if (id === prefix || id.startsWith(prefix + ':')) {
				touched.add(seg.target);
				this.map.delete(id);
			}
		}
		if (touched.size) this.onChange([...touched]);
		return [...touched];
	}

	renamePrefix(from, to) {
		const next = new Map();
		const touched = new Set();
		for (const [id, seg] of this.map) {
			if (id === from || id.startsWith(from + ':')) {
				const nid = to + id.slice(from.length);
				next.set(nid, seg);
				touched.add(seg.target);
			} else {
				next.set(id, seg);
			}
		}
		this.map = next;
		if (touched.size) this.onChange([...touched]);
		return [...touched];
	}

	compose(target) {
		const parts = [];
		for (const seg of this.map.values()) {
			if (seg.target === target && seg.str) parts.push(seg.str);
		}
		return parts.join(' ');
	}

	describe() {
		return [...this.map].map(([id, seg]) => ({ id, target: seg.target, transform: seg.str }));
	}

	clear() {
		const touched = [...new Set([...this.map.values()].map((s) => s.target))];
		this.map.clear();
		if (touched.length) this.onChange(touched);
		return touched;
	}
}