# Python 工具链使用方法简要说明

依赖：psd-tools
``` sh
# 相对位置：项目根目录。ls 输出会出现 characters/、config.json等。
pip install psd-tools # 需 >= 1.7.x
# 步骤：PSD → 图集 PNG + 同名层树 JSON
python psd2layers.py --datas __psd_file.psd__ characters/__character__/character.png
# 生成文件：
# - characters/__character__/character.png    —— 已拆层的 PNG 材质
# - characters/__character__/character.json   —— 输入 PSD 层次和顺序数据 JSON。

# 步骤：层树 JSON → image / layout / skeleton
python layers2model.py --json characters/__character__/character.json --dir characters/__character__ --write
# - characters/__character__/character.json
```