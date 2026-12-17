#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
psd2layers.py — 把 PSD 的可见图层横向排成一张 PNG 图集，并可导出层树 JSON

用法:
    python psd2layers.py --datas <输入.psd> <输出.png>
    python psd2layers.py <输入.psd> <输出.png>        # 只出图集

    --datas   额外写出 <输出.png 同 stem>.json，供 layers2model.py 读取
    --frame   给每块素材画品红边框（仅调试；生成正式图集时不要加）

产物约定（与 layers2model.py 的契约）:
    <输出.png>   一行横向排列的 RGBA 图集，块间留 gap=3 像素
    <同名>.json  按 psd-tools 的 background → foreground 顺序 DFS 展开的层树：
                 组节点 {type:'group', name, psd_location, children:[...]}
                 层节点 {type:'layer', name, x,y,width,height, psd_location}
                 x/y/width/height 是图集裁切框；psd_location 是 PSD 画布上的
                 内容包围盒（已裁掉透明边距），用于生成 layout.parts.place。

注意:
    · 只处理可见图层。隐藏的组（连同其内部子层）与隐藏的普通图层一律跳过，
      否则备份层 / 草稿层会混进图集并污染组包围盒（pivot）。
    · psd-tools 的迭代顺序自 1.7.x 起为「背景 → 前景」，与 Photoshop 图层面板
      相反；这正好是 layout.order 需要的绘制顺序，请勿反转。要求 psd-tools >= 1.7.x。
    · --datas 的 JSON 路径由输出 PNG 推导，无法单独指定；正式流程建议固定输出
      为 characters/<角色>/character.png，从而得到 character.json 与
      layers2model.py 的 --atlas-file 默认值一致。
    · 图层名 / 组名会原样作 id，含空格 / 括号 / # 均可；但同名层、同名组、
      以及组名与层名交叉重名都会造成 id 歧义，layers2model.py 会拒绝生成。
"""

import sys
import os
import json
from PIL import Image, ImageDraw
from psd_tools import PSDImage


def union_bbox(nodes):
	"""
	根据子节点（已带 psd_location）求内容包围盒的并集。
	只统计真正导出成功的 layer 节点，组节点本身不产像素、仅透传其 children。
	返回 {"x","y","width","height"} 或 None（没有任何可见内容时）。
	"""
	min_x = min_y = None
	max_x = max_y = None

	def accum(node):
		nonlocal min_x, min_y, max_x, max_y
		if node.get("type") == "group":
			for c in node.get("children", []):
				accum(c)
			return
		loc = node.get("psd_location")
		if not loc:
			return
		x0, y0 = loc["x"], loc["y"]
		x1, y1 = x0 + loc["width"], y0 + loc["height"]
		min_x = x0 if min_x is None else min(min_x, x0)
		min_y = y0 if min_y is None else min(min_y, y0)
		max_x = x1 if max_x is None else max(max_x, x1)
		max_y = y1 if max_y is None else max(max_y, y1)

	for n in nodes:
		accum(n)

	if min_x is None:
		return None
	return {
		"x": min_x,
		"y": min_y,
		"width": max_x - min_x,
		"height": max_y - min_y,
	}


def build_layer_tree(layers):
	"""
	构建保留层次结构的图层树，只保留可见节点。
	可见的组记录为 {"_is_group": True, "name": ..., "children": [...]}
	可见的普通图层直接记录为图层对象。

	psd-tools 的 Group / PixelLayer 等均有 .visible；组被隐藏时其内部子层
	即便 visible=True 也不应导出，因此进入组之前先判断。
	"""
	tree = []
	for layer in layers:
		if not layer.visible:
			continue
		if layer.is_group():
			children = build_layer_tree(layer)
			# 只添加非空的组
			if children:
				tree.append({
					"_is_group": True,
					"name": layer.name,
					"children": children
				})
		else:
			tree.append(layer)
	return tree


def main(psd_path, output_path, gap=3, draw_frame=False, export_datas=False):
	# 1. 打开 PSD 文件
	try:
		psd = PSDImage.open(psd_path)
	except Exception as e:
		print(f"无法打开 PSD 文件: {e}")
		return

	# 2. 构建图层树
	layer_tree = build_layer_tree(psd)
	if not layer_tree:
		print("没有找到可见的图层。")
		return

	# 3. 处理图层树：转换、裁剪、记录信息
	pil_images = []
	layer_data_list = []   # 根级别的 JSON 节点
	current_x = [0]        # 用列表包装以便在嵌套函数中修改
	max_height = [0]       # 用列表包装以便在嵌套函数中修改

	def process_node(node, json_parent_list):
		"""递归处理节点，生成图像列表和 JSON 结构"""
		# --- 处理图层组 ---
		if isinstance(node, dict) and node.get("_is_group"):
			group_info = {
				"type": "group",
				"name": node["name"],
				"children": []
			}
			json_parent_list.append(group_info)
			# 先递归处理子元素（子节点的 psd_location 会在处理时算好）
			for child in node["children"]:
				process_node(child, group_info["children"])
			# 子层全部失败时留下空组会让人误判骨骼，直接撤掉（不影响其余节点顺序）
			if not group_info["children"]:
				json_parent_list.remove(group_info)
				return
			# 组的包围盒 = 所有子图层「内容包围盒」的并集，排除周围空白。
			# 组图层自带的 left/top/width/height 往往是整块画布尺寸，不能直接用。
			group_loc = union_bbox(group_info["children"])
			if group_loc is not None:
				group_info["psd_location"] = group_loc

		# --- 处理普通图层 ---
		else:
			layer = node
			try:
				img = layer.topil()
				if img is None:
					print(f"跳过空图层: {layer.name}")
					return

				# 确保 RGBA 模式
				if img.mode != 'RGBA':
					img = img.convert('RGBA')

				# 裁剪掉最外围的透明像素
				bbox = img.getbbox()
				if bbox is None:
					print(f"跳过完全透明的图层: {layer.name}")
					return

				# 先按 bbox 裁掉周围一圈透明像素，png 用的就是裁后的图
				img = img.crop(bbox)

				# 记录该元素在裁剪后原始 PSD 画布中的真实位置（不含透明边距）。
				# layer.left / layer.top 是图层在画布中的左上角坐标（含透明边距），
				# bbox 为被裁掉的透明边距，叠加后即得到可见内容的真实左上角；
				# width/height 用裁后尺寸，确保和导出的 png 完全一致。
				psd_location = {
					"x": int(layer.left) + bbox[0],
					"y": int(layer.top) + bbox[1],
					"width": img.width,
					"height": img.height,
				}

				# 绘制边框（如启用）
				if draw_frame:
					draw = ImageDraw.Draw(img)
					draw.rectangle(
						[0, 0, img.width - 1, img.height - 1],
						outline=(255, 0, 255, 255),  # #ff00ff
						width=1
					)

				# 记录 JSON 信息
				layer_info = {
					"type": "layer",
					"name": layer.name,
					"x": current_x[0],
					"y": 0,
					"width": img.width,
					"height": img.height,
					"psd_location": psd_location,
				}
				json_parent_list.append(layer_info)

				# 保存图像并更新布局参数
				pil_images.append(img)
				current_x[0] += img.width + gap
				if img.height > max_height[0]:
					max_height[0] = img.height

			except Exception as e:
				print(f"跳过无法处理的图层 '{layer.name}': {e}")

	# 开始递归处理
	for node in layer_tree:
		process_node(node, layer_data_list)

	if not pil_images:
		print("没有成功处理任何图层。")
		return

	# 修正总宽度
	total_width = current_x[0] - gap

	# 4. 创建带透明通道的空白画布
	canvas = Image.new('RGBA', (total_width, max_height[0]), (0, 0, 0, 0))

	# 5. 将图层并排粘贴到画布上
	x_offset = 0
	for img in pil_images:
		canvas.paste(img, (x_offset, 0), img)
		x_offset += img.width + gap

	# 6. 保存 PNG
	canvas.save(output_path, 'PNG')
	frame_msg = "（已添加图层边界框）" if draw_frame else ""
	print(f"成功导出至: {output_path} (共 {len(pil_images)} 个图层){frame_msg}")

	# 7. 导出 JSON 数据文件
	if export_datas:
		json_path = os.path.splitext(output_path)[0] + '.json'
		try:
			with open(json_path, 'w', encoding='utf-8') as f:
				json.dump(layer_data_list, f, ensure_ascii=False, indent=2)
			print(f"成功导出数据至: {json_path}")
		except Exception as e:
			print(f"导出 JSON 失败: {e}")


if __name__ == '__main__':
	args = sys.argv[1:]

	# 解析可选参数
	draw_frame = '--frame' in args
	if draw_frame:
		args.remove('--frame')

	export_datas = '--datas' in args
	if export_datas:
		args.remove('--datas')

	# 校验输入/输出路径
	if len(args) != 2:
		print("用法: python psd2layers.py [--datas] [--frame] <输入.psd> <输出.png>")
		sys.exit(1)

	input_psd = args[0]
	output_png = args[1]
	main(input_psd, output_png, gap=3, draw_frame=draw_frame, export_datas=export_datas)
