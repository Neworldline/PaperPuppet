# PaperPuppet

**Sakarwei Open PaperPuppet (SOPP)/「纸偶」**

<center><img src="./assets/preview.png"/></center>

一个虚拟形象呈现工具，由皮影戏和纸偶启发。旨在提供一种相对简单的办法，在电脑中呈现虚拟形象，在某些场景下低成本地替代 Live2D。

受到纸偶和皮影戏之启发，我提出设想使用类似纸偶之办法呈现角色。此项目动画动作等实现办法，不使用网格变形，而使用类似纸偶的移动、旋转等实现动画，同时发挥网页前端的灵活性实现变种、翻转等。

<center><img src="./assets/describe.png"/></center>

- 本项目提供了什么？
  - 一套 JS 文件和演示 HTML 文档，实现虚拟形象的呈现
    - 其中 JS 相关注释以补丁形式提供。
  - 部分从零创作文档记录（来自合作创作者）
- **特点**：编辑门槛相对较低、调整参数较为方便、依赖前端技术。
- **理想应用场景**：活动吉祥物、网页挂件、桌面宠物等。

优点：与Live2D、VRM、3D模型相比，制作一个「纸偶」模型应该会简单不少。只要一个调配好的PSD（图层命名和分组、拆分活动元素），就可以实现一个角色。

## 稍微注意！
### 重要提醒
1. **本项目部分代码由AI参与编辑和维护！**（过敏源：AI）
2. **本项目目前缺乏完善的文档！Sakarwei 鼓励开发者使用AI工具辅助开发和创作模型。**
3. **部分工具链使用 AI 生成，在命令行界面中运行且需要参数，可能需要一定的开发基础。**
4. 目前数据格式已经基本定调，正在进行功能补充。

### 目前缺点
- `psd2layers.py`和`layers2model.py`由 AI 生成，目前虽然可用，但内部认为并不好用（下文会提到），反而是`psd2layers.py`生成的数据JSON配合免费AI更方便，所以目前没有合二为一的打算。
- 缺少好用的可视化编辑工具——尤其是动画和鼠标部分，这些是工具链目前还没覆盖的。

## 快速上手
- 快速启动：本项目提供的`stage.html`即演示网页文件，但一般需要HTTP服务器（主要是因为 `file` 协议常受浏览器限制，不可随意访问本地其他文件）。
- 页面引用：见下文“其它页面引用和定制化改造”部分。
- 编辑模型：目前在`tools/`目录内提供了数个 Python 脚本：
  - **目前痛点**缺乏可用、好用的图形编辑工具，尤其是动画、鼠标追踪、人设和时间表等功能。
  - 其中`psd2layers.py`可以实现将PSD转换为带位置数据的JSON数据文件和拆层PNG材质图像，
  - `layers2model.py`可以将`psd2layers.py`产生的JSON数据文件转换为基础可用的模型数据，含`layout.json`、`image.json`和`skeleton.json`。但是动画、人设等信息仍需人工编辑JSON数据文本补充——**正好触及我「纸偶」相关痛点**。

## 页面引用和定制化改造
`demo.html`中提供了之的引入方法：
``` html
  <div id="sopp_ni_html_element">
  <div id="sopp_app">
    <svg id="sopp_stage" xmlns="http://www.w3.org/2000/svg" aria-label="角色立绘"></svg>
  </div>
  <div id="sopp_schedule_overlay" hidden></div><div id="sopp_action_buttons"></div>
  <script type="module" src="./js/app.js"></script>
  <script>
    const sopp_config={
      model: "welcoming-cat-girl-cpj"
    } // 使用者可以在这里加入或修改自己的配置
  </script>
```
SOPP 还提供了不少接口，欢迎外部 JS 调用以实现交互。为避免与其他成分 JS “撞车”，调用相关接口多以`sopp_`或`sopp.`为前缀。

## 公开化愿景

核心动机：降低虚拟形象模型“生动化”门槛，此前Live2D方案一需要授权、花费购买软件，二需要大量编辑工作，使得 OC 形象“生动化”需要耗费大量成本。希望我项目可以鼓励所有开发者或非开发者设计和采用自己的模型。
理想应用场景：活动吉祥物、桌面宠物等。

## 关于授权

1. 项目许可证`LICENSE`授权范围只包括本项目的 JS、CSS、HTML和Python 部分。
2. 本项目代码及两个演示形象（`demo`和`manimaneki-neko-girl-zyl`）和演示文档内容（`docs/*`），以**CC BY-SA 4.0**协议授权。

## 公开化

2026年12月3日，此项目决定公开化。原仓库因隐私信息不予公开，此是经过整理后创建的新仓库。
2026年12月17日（预计），项目上网并对外公开。

---

其它数据

``` text
公开化愿景/Shiwg zu publikkar：
- 结合纸偶对我启发、为虚拟形象的呈现提供一个新的解决方案，门槛更低、质量更高。
- 提供一种相对简单的办法在电脑中呈现虚拟形象，在某些场景下低成本地替代 Live2D。
- 吸引更多人尝试制作「纸偶」模型、扩充我生态。

鸣谢/Astamr:
- 106012980-20120119-360XS: （内部ID）
  + StarShine （自定义署名）
  + Neworld （自定义署名）
- 98d1671bc-33130000-Sakarwei

管理标记数据/Zílk：

> Réctiugzo: Sakarwei Open Paperpuppet (publikkarnitte bufrahi)
>
> Publikkar jmipau:          2026-12-06
> Verutte publikkar úkina:   2026-12-16
> Réctijmip úkiruce:         2026-12-04
> Cilitteú kilsau:           2026-11-14 (lichtni 201114)
> Ksútte Ugzora:             106012980-20120119-360XS
> 
> Zudora ausimr: ahciushm zu Chinesisch kujmiot von publikkar!!
> 
> Signature: 106012980-20120119-360XS
> LichtRuce Hash: cd045467def642575c19a1c2c157d9daa156e680b27dd48384971b55a837e324
> Iushmau: 2026-12-16
```

<style>img{height:220px}</style>