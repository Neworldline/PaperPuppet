#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
layers2model.py — 把 psd2layers.py --datas 导出的 JSON 生成 image.json / layout.json / skeleton.json

用法:
	python layers2model.py --json character.json --dir characters/demo            # 预览
	python layers2model.py --json character.json --dir characters/demo --write    # 写入

可选参数（坐标变换）:
	--scale FLOAT          PSD → 画布的缩放，默认 1
	--origin X Y           PSD 画布左上角对应到角色画布的原点，默认 0 0
	--canvas W H           角色画布尺寸，默认 400 600
	--atlas-file NAME      图集文件名，默认 character.png
	--atlas-scale FLOAT    图集溯源缩放标记，默认 1（基线示例为 2；渲染不读此字段）
	--name NAME            角色名，默认取 JSON 文件名

变换公式（对 psd_location 与组并集框一律适用）:
	place = [(psd.x - origin.x) * scale, (psd.y - origin.y) * scale,
			 psd.width * scale, psd.height * scale]
	不给 --scale / --origin 时即 1:1（直接取 psd_location 原值）。

生成内容（遵循当前格式：材质归 image / 布局与顺序归 layout / 分组与 pivot 归 skeleton）:
	image.json
	  elements[#<PSD 图层名>] = { box:[x,y,w,h] }   box = 导出 JSON 的 x/y/width/height
	  layers[]              = { id, label, transform, part, anchor }
	  source                = { kind:'png-atlas', file, atlas:{width,height,scale} }
	  canvas                = { width, height, viewBox }
	  defsSelector          = 'defs'（基线保留字段；png-atlas 模式不读）
	layout.json
	  parts[#<名称>]        = { place:[x,y,w,h] }
	  order                 = 按导出 JSON 数组顺序（DFS 展开组）的全部层 id
	  bindings[<层 id>]    = { part:'#<层 id>' }（纯占位，不做变体推断）
	  hitRegions            = []（留空，交由人工处置点击区）
	  canvas                = { width, height, viewBox }
	skeleton.json
	  bones                 = 每个 PSD 组一根 bone（组名作 id，嵌套作 parent），
								外加 root 挂顶层散层；layers = 直属层、不重复归属
								pivot = 组内容包围盒中心经变换（几何中心，非语义关节点）
	  groups / layerOverrides / initialPose = {}
	  priority / canvas     = 基线保留字段（Skeleton 构建不读）
	  不写 drawOrder

不生成的旧痕迹字段（生成期即不写入，无任何清理 / 报警逻辑）:
	canvas.mirrorAxisX、image/layout 的 mirrorTransform、
	elements[#id].psd、layer.slot / variants / default / gaze、
	layer.hit、skeleton.drawOrder、skeleton.groups 的语义分组。

坐标基线：app.js 用 config.json 的 size 覆盖 image.canvas，而 place / anchor / pivot
由 --canvas 决定，故 --canvas 必须与 config.size 一致（默认 400 600 已与默认配置对齐）。

id 一律原样保留 PSD 名称（含空格 / 括号 / # 字符），元素键加 '#' 前缀。
不做任何语义推断：备份层、同部位多形态层都按 PSD 顺序全量登记。
"""

import argparse
import json
import math
import sys
from pathlib import Path


def dump(data):
	return json.dumps(data, ensure_ascii=False, indent=2) + '\n'


def quads(loc):
	"""psd_location（dict 或四元组）→ [x, y, w, h]"""
	if isinstance(loc, (list, tuple)) and len(loc) == 4:
		return [float(v) for v in loc]
	if isinstance(loc, dict):
		return [float(loc[k]) for k in ('x', 'y', 'width', 'height')]
	return None


class Collector:
	"""按导出 JSON 的数组顺序 DFS，收集层、组、层归属"""

	def __init__(self, nodes):
		self.layers = []        # [(name, info, owner_bone)]
		self.groups = []        # [(name, children, loc, parent_bone)]
		self.names = []
		self._walk(nodes, 'root')

	def _walk(self, nodes, owner):
		for n in nodes:
			if n.get('type') == 'group':
				name = n['name']
				children = n.get('children') or []
				self.groups.append({
					'id': name,
					'parent': owner,
					'loc': quads(n.get('psd_location')),
					'children': children,
				})
				self._walk(children, name)
			else:
				name = n['name']
				self.names.append(name)
				self.layers.append({
					'id': name,
					'box': [n['x'], n['y'], n['width'], n['height']],
					'psd': quads(n.get('psd_location')),
					'bone': owner,
				})


def main():
	ap = argparse.ArgumentParser(description='由 psd2layers 导出 JSON 生成 SOPP 三文件')
	ap.add_argument('--json', required=True, help='psd2layers.py --datas 导出的 JSON 路径')
	ap.add_argument('--dir', required=True, help='输出角色目录（image/layout/skeleton 写到这里）')
	ap.add_argument('--write', action='store_true', help='写回文件；省略则只预览')
	ap.add_argument('--scale', type=float, default=1.0, help='PSD → 画布缩放，默认 1')
	ap.add_argument('--origin', type=float, nargs=2, default=(0.0, 0.0), metavar=('X', 'Y'))
	ap.add_argument('--canvas', type=float, nargs=2, default=(400.0, 600.0), metavar=('W', 'H'))
	ap.add_argument('--atlas-file', default='character.png')
	ap.add_argument('--atlas-scale', type=float, default=1.0)
	ap.add_argument('--name', default=None)
	args = ap.parse_args()

	src = Path(args.json)
	out = Path(args.dir)
	if not src.is_file():
		sys.exit(f'[错误] 找不到 {src}')
	if not out.is_dir():
		sys.exit(f'[错误] 输出目录不存在：{out}')
	if args.scale <= 0 or not math.isfinite(args.scale):
		sys.exit('[错误] --scale 必须是正数')

	nodes = json.loads(src.read_text(encoding='utf-8'))
	if not isinstance(nodes, list) or not nodes:
		sys.exit('[错误] 导出 JSON 应为非空数组')

	c = Collector(nodes)
	if not c.layers:
		sys.exit('[错误] 导出 JSON 里没有任何 layer 节点')

	dup = [n for n in set(c.names) if c.names.count(n) > 1]
	if dup:
		sys.exit('[错误] PSD 图层名重复，无法直接作 id：' + ', '.join(sorted(dup)))
	group_ids = [g['id'] for g in c.groups]
	if len(set(group_ids)) != len(group_ids):
		sys.exit('[错误] PSD 组名重复，无法直接作 bone id')
	# 骨骼 id 与层 id 交叉重名会让动作目标解析成骨骼而非层，属确定性歧义
	clash = sorted(set(group_ids) & set(c.names))
	if clash:
		sys.exit('[错误] PSD 组名与图层名交叉重复，无法作 bone id / 层 id：' + ', '.join(clash))

	W, H = args.canvas
	ox, oy = args.origin
	k = args.scale

	def place_of(q):
		if q is None:
			return None
		return [(q[0] - ox) * k, (q[1] - oy) * k, q[2] * k, q[3] * k]

	def center_of(q):
		return [(q[0] - ox + q[2] / 2) * k, (q[1] - oy + q[3] / 2) * k]

	def r(v, nd=3):
		f = round(float(v), nd)
		return int(f) if f == int(f) else f

	def nums(seq, nd=3):
		return [r(v, nd) for v in seq]

	# ---------- image.json ----------
	atlas_w = max(l['box'][0] + l['box'][2] for l in c.layers)
	atlas_h = max(l['box'][1] + l['box'][3] for l in c.layers)
	elements = {}
	parts = {}
	bindings = {}
	layers = []
	for l in c.layers:
		key = '#' + l['id']
		elements[key] = {'box': nums(l['box'], 0)}
		q = l['psd'] if l['psd'] is not None else l['box']
		pl = nums(place_of(q))
		parts[key] = {'place': pl}
		bindings[l['id']] = {'part': key}
		layers.append({
			'id': l['id'],
			'label': l['id'],
			'transform': '',
			'part': key,
			'anchor': nums([pl[0] + pl[2] / 2, pl[1] + pl[3] / 2]),
		})

	canvas = {
		'width': r(W, 0), 'height': r(H, 0),
		'viewBox': f'0 0 {r(W, 0):g} {r(H, 0):g}',
	}
	name = args.name or src.stem

	image = {
		'$schema': 'SOPP/image@1',
		'name': name,
		'description': f'由 {src.name} 转换：elements.box 为图集裁切框；'
					   f'layout.parts.place 由 psd_location 经 (p - origin) × scale 映射',
		'canvas': canvas,
		'source': {
			'kind': 'png-atlas',
			'file': args.atlas_file,
			'atlas': {'width': r(atlas_w, 0), 'height': r(atlas_h, 0), 'scale': args.atlas_scale},
		},
		'defsSelector': 'defs',
		'layers': layers,
		'elements': elements,
	}

	# ---------- layout.json ----------
	layout = {
		'$schema': 'SOPP/layout@1',
		'name': name,
		'canvas': canvas,
		'parts': parts,
		'bindings': bindings,
		'hitRegions': [],
		'order': list(c.names),
	}

	# ---------- skeleton.json ----------
	bones = [{
		'id': 'root', 'parent': None, 'label': '整体',
		'pivot': nums([W / 2, H / 2]),
		'layers': [l['id'] for l in c.layers if l['bone'] == 'root'],
	}]
	for g in c.groups:
		q = g['loc']
		pivot = nums(center_of(q)) if q is not None else nums([W / 2, H / 2])
		bones.append({
			'id': g['id'],
			'parent': g['parent'] or 'root',
			'label': g['id'],
			'pivot': pivot,
			'layers': [l['id'] for l in c.layers if l['bone'] == g['id']],
		})
	skeleton = {
		'$schema': 'SOPP/skeleton@1',
		'description': '纸偶骨骼：pivot 取 PSD 组内容包围盒中心（几何中心，非语义关节点）；'
					   '绘制顺序归 layout.json 的 order，与骨骼定义解耦。',
		'priority': {
			'over': ['manifest.json', 'layout.json', 'image.json'],
			'rules': {
				'bones[].pivot': '骨骼关节点以本文件为准',
				'bones[].layers': '层归属以本文件为准',
				'layerOverrides': '层字段覆盖以本文件为准',
				'groups': '骨骼分组以本文件为准',
				'manifest.files.skeleton': 'manifest 只指路，不内联骨骼数据',
			},
		},
		'canvas': canvas,
		'bones': bones,
		'groups': {},
		'layerOverrides': {},
		'initialPose': {},
	}

	# ---------- 自检 ----------
	problems = []
	keys = set(elements)
	if keys != set(parts):
		problems.append('elements 与 parts 键集合不一致')
	if set(c.names) != set(layout['order']) or len(layout['order']) != len(c.names):
		problems.append('layout.order 与层集合不一致')
	if set(bindings) != set(c.names):
		problems.append('layout.bindings 与层集合不一致')
	for key, e in elements.items():
		if set(e) != {'box'} or not (isinstance(e['box'], list) and len(e['box']) == 4):
			problems.append(f'elements[{key}] 不是纯 box 四元组')
	for key, p in parts.items():
		if set(p) != {'place'} or not (isinstance(p['place'], list) and len(p['place']) == 4):
			problems.append(f'parts[{key}] 不是纯 place 四元组')
	for l in layers:
		if l['part'] not in keys:
			problems.append(f'层 {l["id"]} 的 part 无对应 elements')
		if set(l) != {'id', 'label', 'transform', 'part', 'anchor'}:
			problems.append(f'层 {l["id"]} 混入额外字段')
	bone_ids = [b['id'] for b in bones]
	if len(bone_ids) != len(set(bone_ids)):
		problems.append('bone id 重复')
	for b in bones:
		if b['parent'] is not None and b['parent'] not in bone_ids:
			problems.append(f'bone {b["id"]} 的 parent 不存在')
		if not (isinstance(b['pivot'], list) and len(b['pivot']) == 2
				and all(isinstance(v, (int, float)) and math.isfinite(v) for v in b['pivot'])):
			problems.append(f'bone {b["id"]} 的 pivot 非法')
	assigned = [lid for b in bones for lid in b['layers']]
	if len(assigned) != len(set(assigned)):
		problems.append('同一层被多根 bone 声明')
	if set(assigned) != set(c.names):
		problems.append('bone.layers 未覆盖全部层')
	if 'drawOrder' in skeleton or 'drawOrder' in skeleton['priority']['rules']:
		problems.append('skeleton 仍含 drawOrder')
	# 生成期不得写入旧痕迹字段（不是清理、不是报警，只是保证本脚本不产出它们）
	for label, obj, banned in [
		('image', image, ('mirrorTransform',)),
		('layout', layout, ('mirrorTransform',)),
		('skeleton', skeleton, ('drawOrder',)),
	]:
		for f in banned:
			if f in obj:
				problems.append(f'{label} 仍含旧痕迹字段 {f}')
	for label, cv in [('image', image['canvas']), ('layout', layout['canvas']),
					  ('skeleton', skeleton['canvas'])]:
		if set(cv) != {'width', 'height', 'viewBox'}:
			problems.append(f'{label}.canvas 混入额外字段')
	if problems:
		sys.exit('[错误] 自检未通过:\n  - ' + '\n  - '.join(problems))

	# ---------- 输出 ----------
	mode = f'scale={k:g}, origin=({ox:g},{oy:g})' if (k != 1 or ox or oy) else '1:1（未给变换参数）'
	print(f'输入: {src}')
	print(f'输出目录: {out}')
	print(f'  · 图层 {len(c.layers)} 个 / PSD 组 {len(c.groups)} 个（嵌套保留）')
	print(f'  · 画布 {r(W,0):g}×{r(H,0):g}，坐标变换 {mode}')
	print(f'  · image.elements {len(elements)} 条，图集 {r(atlas_w,0):g}×{r(atlas_h,0):g}'
		  f'，source.file={args.atlas_file}')
	print(f'  · layout.parts {len(parts)} 条 place；order {len(layout["order"])} 层（按 PSD 顺序）；'
		  f'bindings {len(bindings)} 条 part 占位；hitRegions 留空')
	print(f'  · skeleton.bones {len(bones)} 根（root + 每根 PSD 组）；groups 留空；无 drawOrder')
	print('  · 自检通过：两表键一致、box/place 合法、order 完整、层归属唯一且全覆盖、'
		  'pivot 合法、无旧痕迹字段')
	print(f'  · 提示：config.json 的 size 需为 [{r(W,0):g}, {r(H,0):g}]；'
		  f'图集文件名需为 {args.atlas_file}')

	if args.write:
		(out / 'image.json').write_text(dump(image), encoding='utf-8')
		(out / 'layout.json').write_text(dump(layout), encoding='utf-8')
		(out / 'skeleton.json').write_text(dump(skeleton), encoding='utf-8')
		print('[已写入] image.json, layout.json, skeleton.json')
	else:
		print('[预览] 未写文件；加 --write 生效')


if __name__ == '__main__':
	main()
