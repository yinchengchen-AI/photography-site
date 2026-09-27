/**
 * 种子数据
 * ---------------------------------------------------------------------------
 * 把静态站时期写死在 HTML 里的内容一次性灌进数据库，
 * 让后台一打开就有真实数据可用、前台渲染结果与之前一致。
 *
 * 幂等：所有写入都用 INSERT OR IGNORE / ON CONFLICT 处理，
 * 重复执行不会产生重复行，也不会覆盖你后来在后台改过的内容。
 *
 *   npm run seed
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../config.js';
import { getDb, run, one, tx } from './index.js';
import { migrate } from './migrate.js';
import { SETTING_DEFAULTS } from '../models/settings.js';

/* ── 相册 ─────────────────────────────────────────────────────────────── */

const ALBUMS = [
  {
    slug: 'portrait',
    name: '人像',
    nameEn: 'Portrait',
    seriesNo: 'Series 01',
    description: '用最少的器材、最慢的节奏，去换对方卸下防备的那几分钟。',
    period: '2024 — 至今',
    note: '胶片为主',
    sort: 0,
  },
  {
    slug: 'landscape',
    name: '风景',
    nameEn: 'Landscape',
    seriesNo: 'Series 02',
    description: '等人走完、风停下来的那半分钟。风景照的门槛从来不是机位。',
    period: '2023 — 2025',
    note: '长焦压缩',
    sort: 1,
  },
  {
    slug: 'street',
    name: '街头',
    nameEn: 'Street',
    seriesNo: 'Series 03',
    description: '入夜之后，城市的对比度会自己升上来，我只需要走过去。',
    period: '2025 — 至今',
    note: '手持高感',
    sort: 2,
  },
  {
    slug: 'still',
    name: '静物',
    nameEn: 'Still Life',
    seriesNo: 'Series 04',
    description: '一道光只停留几分钟。静物练的是「看见」而不是「拍到」。',
    period: '2025 — 至今',
    note: '中画幅',
    sort: 3,
  },
];

/* ── 照片 ─────────────────────────────────────────────────────────────── */

const PHOTOS = [
  {
    slug: 'hero-rain', album: 'street', title: '雨夜独行',
    caption: '雨把路面变成第二块画布。等那个撑伞的人走到两块反光之间才按快门——早半秒，画面就散了。',
    alt: '雨夜的街道，一个人撑着半透明的伞走过，湿沥青反射着远处的钠灯与一块红色霓虹',
    camera: 'Leica M6', lens: 'Summilux 35mm f/1.4 ASPH', focal: '35mm',
    aperture: 'ƒ/1.8', shutter: '1/60s', iso: 'ISO 1600', shotDate: '2026.03', place: '杭州 · 湖滨',
    featured: true, sort: 0,
  },
  {
    slug: 'street-alley', album: 'street', title: '巷口的光',
    caption: '招牌的色温互不相同，钨丝灯偏黄、日光灯偏青。让它们同时在画面里，色彩就自己开始叙事。',
    alt: '黄昏的窄巷，成排的招牌亮着，一个行人走过时留下轻微的运动模糊',
    camera: 'Fujifilm X-Pro3', lens: 'XF 23mm f/2', focal: '23mm',
    aperture: 'ƒ/2', shutter: '1/125s', iso: 'ISO 800', shotDate: '2026.03', place: '杭州 · 十五奎巷',
    sort: 1,
  },
  {
    slug: 'street-shadow', album: 'street', title: '正午的影子',
    caption: '夏天中午，光圈收到 f/8 也压不住的光比。俯拍让影子成为画面的主体——人反而成了注脚。',
    alt: '俯视人行横道，行人的长影斜切过浅色路面，其余空无一人',
    camera: 'Leica M6', lens: 'Summicron 28mm f/2', focal: '28mm',
    aperture: 'ƒ/8', shutter: '1/1000s', iso: 'ISO 200', shotDate: '2025.07', place: '杭州 · 中山中路',
    sort: 2,
  },
  {
    slug: 'portrait-window', album: 'portrait', title: '窗边的侧脸',
    caption: '只用一扇窗。让她把脸转开四分之三，光就顺着颧骨滑下来，其余全部交给暗部。',
    alt: '窗边的年轻女性侧脸，单侧柔光勾勒出轮廓，其余部分沉在暗影里',
    camera: 'Mamiya RZ67', lens: '110mm f/2.8', focal: '110mm',
    aperture: 'ƒ/2.8', shutter: '1/125s', iso: 'ISO 400', shotDate: '2026.01', place: '工作室',
    sort: 0,
  },
  {
    slug: 'portrait-craftsman', album: 'portrait', title: '手艺人',
    caption: '他不太说话，我就先坐在旁边看了两个小时。等钨丝灯的热度让空气里的粉尘显形，才第一次举起相机。',
    alt: '手艺人的双手与半张被钨丝灯照亮的脸，背景沉在暖黑色里',
    camera: 'Leica M6', lens: 'Summilux 50mm f/1.4', focal: '50mm',
    aperture: 'ƒ/1.4', shutter: '1/80s', iso: 'ISO 800', shotDate: '2025.11', place: '龙泉 · 青瓷作坊',
    sort: 1,
  },
  {
    slug: 'portrait-dancer', album: 'portrait', title: '停格',
    caption: '让她在窗前反复做一个动作，等到身体快到极限的那一帧。逆光下人物几乎只剩轮廓，但姿态本身就是全部信息。',
    alt: '舞者的剪影映在磨砂窗前，身体处于动作中途，四周留出大片空白',
    camera: 'Nikon FM2', lens: 'Nikkor 35mm f/2', focal: '35mm',
    aperture: 'ƒ/2.8', shutter: '1/500s', iso: 'ISO 200', shotDate: '2025.09', place: '上海 · 西岸',
    sort: 2,
  },
  {
    slug: 'self-portrait', album: 'portrait', title: '自拍像',
    caption: '把灯放在身后，只留一道门框的边光。拍自己最难的是不表演——所以我把相机抱在胸前，等呼吸慢下来。',
    alt: '摄影师的半身像，胸口松松握着一台机械胶片相机，背后一盏暖灯勾出轮廓',
    camera: 'Nikon FM2', lens: 'Nikkor 50mm f/1.8', focal: '50mm',
    aperture: 'ƒ/2', shutter: '1/30s', iso: 'ISO 3200', shotDate: '2026.04', place: '工作室',
    sort: 3,
  },
  {
    slug: 'land-mist', album: 'landscape', title: '雾中山脊',
    caption: '广角拍雾是记录，长焦拍雾是编排。200mm 把十公里外的山脊叠成一摞纸，层次就是构图本身。',
    alt: '层叠的山脊在晨雾中逐渐溶解，只有最近的一道还留着细节',
    camera: 'Fujifilm GFX 100S', lens: 'GF 250mm f/4', focal: '250mm',
    aperture: 'ƒ/8', shutter: '1/250s', iso: 'ISO 100', shotDate: '2025.12', place: '黄山 · 光明顶',
    featured: true, sort: 0,
  },
  {
    slug: 'land-sea', album: 'landscape', title: '玄武岩与雾',
    caption: '三十秒曝光把海面抹成一团银灰，只剩石头还在原地。阴天是拍长曝最好的天气——光比足够平。',
    alt: '长曝下的海中玄武岩，海水被抹成平滑的银灰色雾状',
    camera: 'Phase One XF', lens: '35mm f/3.5', focal: '35mm',
    aperture: 'ƒ/11', shutter: '30s', iso: 'ISO 64', shotDate: '2025.10', place: '漳州 · 火山岛',
    featured: true, sort: 1,
  },
  {
    slug: 'land-dune', album: 'landscape', title: '沙脊',
    caption: '日落前十二分钟，风把沙脊的棱线刮得像刀口。等这块影子再长一点，对角线就成立了。',
    alt: '逆光下的沙丘棱线，受光面呈暖琥珀色，背光面沉入深影',
    camera: 'Pentax 67II', lens: 'SMC 105mm f/2.4', focal: '105mm',
    aperture: 'ƒ/11', shutter: '1/500s', iso: 'ISO 100', shotDate: '2025.08', place: '敦煌 · 鸣沙山',
    featured: true, sort: 2,
  },
  {
    slug: 'still-cup', album: 'still', title: '晨光里的杯子',
    caption: '早上七点，窗户只放进来一道窄光。挪了三次杯子，才让它正好落在缺口的那个位置。',
    alt: '一只缺口陶杯和折叠的亚麻布放在旧木桌上，一道硬光斜穿而过',
    camera: 'Mamiya RZ67', lens: '110mm f/2.8', focal: '110mm',
    aperture: 'ƒ/4', shutter: '1/125s', iso: 'ISO 200', shotDate: '2026.02', place: '家中 · 餐桌',
    featured: true, sort: 0,
  },
  {
    slug: 'still-branch', album: 'still', title: '枯枝',
    caption: '墙上那道影子才是主体。下午四点以后它移动得很快，我大概只有五分钟。',
    alt: '一个玻璃瓶里插着单支枯枝，靠着素色灰泥墙，墙上有它长长的投影',
    camera: 'Mamiya RZ67', lens: '110mm f/2.8', focal: '110mm',
    aperture: 'ƒ/5.6', shutter: '1/60s', iso: 'ISO 100', shotDate: '2025.06', place: '工作室',
    sort: 1,
  },
];

/* ── 手记 ─────────────────────────────────────────────────────────────── */

const POSTS = [
  {
    slug: 'shooting-in-the-rain',
    title: '等一场雨：雨夜街头的手持快门底线',
    standfirst:
      '1/60s、f/1.8、ISO 1600 是我在雨里能稳住的三条线。这篇拆开讲怎么在噪点和糊掉之间找到那个点，以及为什么我最后把防抖关掉了。',
    category: '技巧', cover: 'hero-rain', tags: ['技巧', '街头'], featured: true, readingTime: 12,
    publishedAt: '2026-03-12T09:00:00.000Z',
    body: `雨天的夜里，街上的信息量会突然变成原来的两倍。路面多了一层倒影，每一盏灯都有了两个位置；而雨本身又给了画面一层噪点状的运动痕迹。这是我最喜欢的天气，也是我废片率最高的天气。

下面这几条不是理论，是过去三个雨季里用掉大约四十卷负片换来的。每条我都会说明「为什么」，因为参数抄过去是没用的——你的手和我的手不一样稳。

## 一、先定快门，再定别的

绝大多数人拍夜里的雨会先把 ISO 拉满，然后祈祷快门够用。我的顺序正好相反：先把快门钉在 **1/60s**，再看光圈，最后才让 ISO 去补剩下的窟窿。

原因是这三者在画面上留下的痕迹性质完全不同。**快门不够，画面直接废掉**——糊了的东西没有补救余地。ISO 高了会出噪点，但噪点是颗粒状的、均匀的，最多让画面脏一点，而胶片本来就有颗粒。光圈开了景深浅，但那是我主动要的效果。

所以 1/60s 是我的地板，不是我的目标。为什么是 1/60 而不是 1/125？因为 35mm 镜头手持、等行人走到位的那一刻按快门，真正决定成败的是行人自身的移动速度，不是我的手抖。人在正常步速下走 1/60 秒大约移动 2 厘米——在 3 米距离上，这点位移可以接受，甚至能让雨伞边缘带出一丝恰到好处的动态。

## 二、光圈开到底，但要接受它的代价

1/60s 定完，f/1.8 几乎是唯一的选择。代价是两个：一是边角画质会明显下降，二是雨伞和人物不能严格在同一焦平面。

第一个代价我认了——夜雨照片的焦点永远在光斑和人物轮廓上，边角本来就是黑的。第二个代价要主动利用：**让伞稍微失焦一点反而更好**，因为半透明的伞在失焦时会变成一块柔和的色块，把人物从背景里托出来。

> 参数是用来兜底的，不是用来复制的。先想清楚这张照片里哪一样东西绝对不能糊，剩下的都可以让步。
> —— 我的拍摄笔记 · 2026 年 3 月

## 三、把防抖关掉

这条最反直觉。我关防抖的原因不是它没用，而是**它让我变懒**。开着防抖的时候，我会不自觉地用到 1/15s，然后得到一堆「背景清晰、行人拖成一条线」的照片——技术上不算废片，但完全不是我想要的。街上拍的是人的动作，不是建筑的静止。

关掉之后，我的身体会自己进入一种更紧的状态：肘部收紧、按快门时屏住呼吸、连拍只按两下。这比任何稳定器都管用。

## 四、曝光补偿减 1/3 到 2/3 档

湿沥青的反光会让测光表严重误判，它以为场景很亮，于是把整张照片压暗，人物的脸就彻底没了。我的做法是**固定减 1/3 到 2/3 档**，然后只保护高光——让霓虹和灯箱有一点溢出没关系，那是雨夜该有的样子。

数码上我会直接看直方图，确认高光没有大面积死白就收工。胶片没有回放，所以养成习惯比什么都重要。

## 五、等，比走更重要

最后一个不是参数。雨夜里我大概会在一盏灯下站十五到二十分钟，什么都不做，只是看人从哪个方向来、走得快不快、伞是什么颜色。真正按下的快门通常不超过五张。

这不是什么玄学。雨夜的光环境在十分钟内是基本不变的，唯一在变的是人。既然变量只有一个，那就把它等对。`,
  },
  {
    slug: 'why-200mm-for-mist',
    title: '为什么要用 200mm 拍雾',
    standfirst: '广角拍雾是记录，长焦拍雾是编排。压缩感会把十公里外的山脊叠成一摞纸——这是构图，不是记录。',
    category: '器材', cover: 'land-mist', tags: ['器材', '风景'], readingTime: 8,
    publishedAt: '2025-12-04T09:00:00.000Z',
    body: `第一次在黄山拍雾，我带的是 24mm。回来一看，三十几张全是「一片白」，什么都认不出来。

广角把雾拍成了一种天气。但雾真正好看的地方不是天气，是**它把空间切成了层**。

## 长焦做了什么

用 200mm 拍同样的场景，山脊之间的距离被压缩，近处的清晰和远处的消失之间只隔了几十米。一层、两层、三层——你开始能数得出来。

这就是压缩感的用处：它把物理距离翻译成了**明暗层级**。而层级是可以用构图去安排的：哪一层要完整、哪一层只露一个边、哪一层彻底化掉。

## 参数上的取舍

雾是低压天气，光比很小，所以参数其实很好办：

- 光圈收到 f/8 —— 长焦景深本来就浅，需要收
- 快门 1/250s 以上 —— 长焦手持的安全线比广角高一档
- ISO 锁 100 —— 光比不大，没必要换噪点

真正难的是**对焦**。自动对焦在低对比度场景里会反复拉风箱，所以雾景我基本全程手动，对在最实的那道山脊上。

## 什么时候不该用长焦

雾太薄的时候。如果雾只盖住了背景、前景还是一清二楚，长焦会把画面变得很平。

薄雾要退回去用广角，让前景有东西撑着，雾作为背景的层次。判断标准很简单：**你能不能在取景器里数出三层**。数得出就用长焦，数不出就换广角。`,
  },
  {
    slug: 'first-ten-minutes',
    title: '和被摄者相处的前十分钟',
    standfirst: '这十分钟不拍照。人像里最难的不是光，是让对方相信镜头后面这个人值得信任。',
    category: '故事', cover: 'portrait-craftsman', tags: ['故事', '人像'], readingTime: 9,
    publishedAt: '2025-11-20T09:00:00.000Z',
    body: `拍《手艺人》那次，我在作坊的角落里坐了两个小时，一次相机都没拿出来。

后来成片里有三张是那天拍的。他后来说：「你要是进门就举相机，我十分钟就把你请出去了。」

## 前十分钟为什么不能拍

因为人在被拍摄的头几分钟里，给出的都是**"照片里的自己"**——一个他准备好的、认为好看的、同时也是假的表情。

你要的不是这个。你要的是他忘了相机存在之后的样子。而让他忘掉相机的唯一办法，是你先成为一个"没有威胁的人"。

## 具体怎么做

我一般会做这几件事：

1. **先把相机放在看得见但够不着的地方。** 它在那里，但不构成威胁。
2. **问一件他愿意讲的事。** 手艺人的作品、家里人的近况、这道工序为什么这么复杂。
3. **自己也说一点。** 单向的提问是审讯，双向的才是聊天。
4. **手上有事做。** 喝水、整理包、看窗外——让身体处于"不准备按快门"的状态。

十分钟之后，你会发现他的肩膀放下来了。这时候再举相机，他不会僵硬。

## 一个反例

也有过失败的。有一次对方是位很健谈的姑娘，我们聊得很开心，但整场下来照片都是"聊天中的她"——表情生动，却没有一刻是静的。

那次的问题在于：**我一直在陪她说话，从来没有安静过**。安静下来，人才会露出没有防备的那一面。

所以第十一分钟开始，我会停止说话。这不是技巧，是让它自然发生。`,
  },
  {
    slug: 'thirty-second-exposure',
    title: '三十秒曝光：把海面抹平之后',
    standfirst: '长曝的难点从来不是器材，是构图。水面一旦变成灰雾，画面就只剩石头的位置关系可以依靠。',
    category: '技巧', cover: 'land-sea', tags: ['技巧', '风景'], readingTime: 7,
    publishedAt: '2025-10-18T09:00:00.000Z',
    body: `第一次用 ND1000 的时候，我以为难点是算曝光时间。拍了几次才明白，算时间是最简单的一步。

## 抹平之后，画面上还剩什么

三十秒曝光会把海浪变成一层灰雾。焦躁的东西全被抹掉了，这是好事——但也意味着**画面的动感没了**。

如果原本的构图是"海浪冲击礁石"，那抹平之后这个叙事就消失了。剩下的只有形状和位置关系。

所以我现在的做法是：**先假设水面不存在**，只用石头、地平线和天空来构图。如果这三样组成的画面已经能看，再考虑上长曝。

## 曝光时间怎么算

不用自己算。基数来自测光：不加滤镜时测到的正确快门是 1/125s，ND1000 是减 10 档，也就是乘以 1024 —— 大约 8 秒。

但这个数只是起点，不是终点。真正决定用几秒的是**你要抹到什么程度**：

- 3–5 秒：浪花还在，但边缘开始拉丝
- 10–15 秒：浪体消失，只剩白色的水流轨迹
- 30 秒以上：完全均匀的灰雾

上面那张《玄武岩与雾》用的 30 秒。再短一点，水面的纹理就会把石头的体块感抢走。

## 器材上真正重要的两件事

一是**稳固的三脚架**。三十秒里任何一次震动都会毁掉整张照片，云台锁紧之后我还会用手压一下。

二是**挡住目镜**。单反的反光板进光会漏到传感器上，长曝时能看见明显的红色光晕。我现在直接用胶带贴住。

其他的，ND 镜片质量、快门线、构图，都比这两件事次要。`,
  },
  {
    slug: 'developing-at-home',
    title: '自冲自扫的第一年，我踩过的坑',
    standfirst: '温度差一度、时间差三十秒，出来的东西就完全不是同一卷。附上我现在的固定流程和一张自查表。',
    category: '器材', cover: 'still-branch', tags: ['器材', '胶片'], readingTime: 10,
    publishedAt: '2025-09-02T09:00:00.000Z',
    body: `第一年我冲废了大概十卷。不是配方不对，是**变量太多又没控制住**。

## 坑一：凭手感控温

一开始我用自来水调温，手伸进去觉得"差不多"就倒药。

问题在于 D-76 的显影速度对温度非常敏感：从 20°C 升到 21°C，显影会快大约 5%。听着不多，但黑白负片的密度差在 5% 上已经能看出来了。

现在的做法：**显影罐和药液一起泡在水浴里，用两支温度计交叉确认**。二十块钱的温度计比"手感"可靠一万倍。

## 坑二：计时不准

倒药要 10 秒、倒出要 15 秒，如果计时从"开始倒"算起，实际显影时间是浮动的。

现在的做法：**从药液倒完、盖上盖子那一刻开始计时**，倒出的时间单独记录并计入调整。同一套流程重复十次，误差能控制在 2 秒以内。

## 坑三：定影不彻底

这个最隐蔽。当时觉得"定影五分钟应该够了"，片子看起来也正常。直到一年后翻出那批负片，发现边角开始发黄——那是残留的银盐在氧化。

现在的做法：**定影时间按厂家推荐值乘 1.5 倍**，并且用透明片基测试确认彻底定透。

## 现在的固定流程

| 步骤 | 参数 |
|---|---|
| 预浸 | 20°C 水，1 分钟 |
| 显影 | D-76 1:1，20°C，9 分 30 秒 |
| 停显 | 2% 醋酸，30 秒 |
| 定影 | 快速定影液，5 分钟 |
| 水洗 | 流水 10 分钟 |
| 去水渍 | 去水渍剂浸泡 30 秒，挂起阴干 |

## 一张自查表

出问题的时候，按这个顺序排查：

- **整卷太薄** → 显影温度低了，或药液疲劳
- **整卷太厚** → 显影温度高了，或时间长了
- **边缘比中心厚** → 显影不均匀，翻动不够
- **片基发黄** → 定影或水洗不彻底
- **有白色斑点** → 水渍，去水渍剂没泡够

把这几条贴在暗房墙上之后，我基本不再需要靠猜了。`,
  },
  {
    slug: 'hard-light-at-noon',
    title: '正午的硬光不是敌人',
    standfirst: '所有人都在劝你避开中午。但正午能给出一年里最锐利的影子——问题只在于你把它放在画面的什么位置。',
    category: '技巧', cover: 'street-shadow', tags: ['技巧', '街头'], readingTime: 6,
    publishedAt: '2025-07-22T09:00:00.000Z',
    body: `每个摄影教程都会告诉你：正午的光太硬，出去拍照是浪费时间。

这句话对了一半。正午的光比确实大得离谱，拍人像会得到眼窝和鼻子下面两团死黑。但**硬光本身不是问题，"硬光照亮了什么"才是问题**。

## 影子才是正午的主角

中午十二点，太阳接近顶光，人和物体投下的影子短而锐利、边缘像刀切。

这时候如果把影子当成画面的主体，一切就通了。上面那张《正午的影子》是俯拍的：人行横道上一个人的长影斜切过浅色路面，人本身只占了画面很小一块。

曝光上反而好办——**对着浅色路面测光，减 1/3 档**，让影子黑到底。硬光的价值就在于它能给出这么干净的黑。

## 什么时候正午确实不能拍

- 人像。除非你就是要那种"眼窝两团黑"的风格
- 大光比的风光。天空和地面差十几档，怎么选都是错的
- 有大量反光材质的场景。高光会溢出一大片

## 一个实用的判断

出门前看一眼：**如果地上有清晰的影子**，那正午就有的拍。

影子是硬光的产物。它有多清楚，说明光有多硬；而它落在什么形状的面上，就是你构图的全部素材。`,
  },
  {
    slug: 'when-is-a-photo-done',
    title: '一张照片到底什么时候算拍完了',
    standfirst: '我的标准是：当我说不出它还能怎么更好的时候。在那之前，它只是素材。关于取舍与停手。',
    category: '故事', cover: 'still-cup', tags: ['故事', '随笔'], readingTime: 5,
    publishedAt: '2025-06-15T09:00:00.000Z',
    body: `我有过一张照片，改了两年。

两年里我重扫了七次、换了三个软件、对比度调了不知道多少遍。每次打开都觉得"再动一点会更好"。

后来我把它删了。因为它从来不是"差点什么"，它只是**在拍下来那一刻就没成立**。

## 素材和作品的界线

素材是"这里有东西"。作品是"我说完了"。

判断方法很简单：**你能不能一口气说出这张照片好在哪**。

说不出来，说明你还在等它自己告诉你——那它还没到。说得出来，而且说完之后你觉得没什么可补充的，那它就成了。

## 停手是技能

改照片是会上瘾的。每次微调都带来一点"我在进步"的错觉，实际上多数调整只是让照片在两种同样平庸的状态之间来回移动。

我给自己定了一条线：**同一张照片不超过三次调整**。三次之后还觉得不对，问题通常不在后期，在于当时少了点什么——构图、时机、或者我自己没想清楚要拍什么。

那就在下次拍摄里解决，而不是在这张照片上继续磨。`,
  },
];

/* ── 器材与履历 ───────────────────────────────────────────────────────── */

const GEAR = [
  ['主力 · 胶片', 'Leica M6 + Summilux 35mm f/1.4 ASPH'],
  ['主力 · 数码', 'Fujifilm X-Pro3 + XF 23mm f/2'],
  ['中画幅', 'Mamiya RZ67 + 110mm f/2.8'],
  ['风景', 'Fujifilm GFX 100S + GF 250mm f/4'],
  ['黑白', 'Nikon FM2 + Nikkor 50mm f/1.8'],
  ['长曝', 'NiSi ND1000 · 10 档减光镜'],
  ['胶片', 'Portra 400 / Ektar 100 / Acros 100 II / HP5 Plus'],
  ['冲洗', '自冲自扫 · D-76 1:1 · 20°C · 9min30s'],
];

const MILESTONES = [
  ['2026', '《显影》个人展 · 杭州', '三十张银盐原作，主题是「城市入夜之后的对比度」。'],
  ['2025', '开始《无人的风景》长期项目', '用长焦压缩的方式拍雾，目前仍在继续。'],
  ['2024', '《面孔练习》人像系列', '一年里拍了四十多个人，多数是陌生人。'],
  ['2023', '停止接商业拍摄', '只留人像委托。把时间换回来，去做自己的项目。'],
];

const ABOUT_BODY = `## 我为什么拍照

最早是因为记性差。二十几岁的时候开始发现，有些事情明明当时觉得一辈子忘不了，两年后连轮廓都想不起来。相机是我找到的、最笨也最可靠的一种对抗方式。

但很快我就不满足于「记录」了。记录只是把发生过的事情搬走一遍，而一张照片真正有意思的地方，在于它把三维的东西压成二维的那一瞬间，有些信息丢失了，有些信息反而被放大——比如一道影子的形状，比如两个人之间的距离。我后来所有的力气，都花在研究这个「压扁」的过程上。

## 为什么一半胶片一半数码

不是因为胶片更「高级」。胶片唯一的优势是它慢：一卷三十六张，拍完才看得见，逼你在按快门之前把该想的都想清楚。它治的是我的毛病——手快、贪多、不思考。

数码的用处正好相反：试错成本低，所以我能干一些胶片干不了的事。夜里手持 1/30 秒、ISO 3200 连拍二十张挑一张，或者在一个地方蹲三个小时等一段光。两者不是风格之争，是两种不同的工作方式。

> 好的照片不是拍到了别人拍不到的东西，是在同一个地方站得比所有人都久。
> —— 写在自己的拍摄笔记第一页

## 怎么看待后期

我的后期只有三件事：**定黑白场、修掉扫描的色偏、把对比度调到我当时眼睛看到的样子**。不换天，不挪人，不做合成。原因是——如果一张照片的成立依赖于后期，那我在现场其实并没有拍到它。

胶片我自冲自扫，D-76 1:1、20°C、九分半。数码走 Capture One，输出前统一加一层极淡的颗粒，让两个来源的作品挂在同一个页面上时不打架。`;

/* ── 执行 ─────────────────────────────────────────────────────────────── */

function readLqipMap() {
  const file = path.join(config.siteRoot, 'assets', 'lqip.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export async function seed({ silent = false } = {}) {
  migrate({ silent: true });

  const log = (msg) => {
    if (!silent) console.log(msg);
  };

  // ── 设置 ──
  tx(() => {
    for (const [key, value] of Object.entries(SETTING_DEFAULTS)) {
      run('INSERT OR IGNORE INTO setting (key, value) VALUES (?, ?)', [key, value]);
    }
    // 种子数据里的自述正文（不覆盖用户已经改过的版本）
    run("UPDATE setting SET value = ? WHERE key = 'about_body' AND value = ''", [ABOUT_BODY]);
  });
  log('  ✓ 站点设置');

  // ── 相册 ──
  tx(() => {
    for (const a of ALBUMS) {
      run(
        `INSERT OR IGNORE INTO album (slug, name, name_en, description, series_no, period, note, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [a.slug, a.name, a.nameEn, a.description, a.seriesNo, a.period, a.note, a.sort]
      );
    }
  });
  log(`  ✓ 相册 ${ALBUMS.length} 个`);

  // ── 照片 ──
  const lqipMap = readLqipMap();
  let photoCount = 0;
  let skipped = 0;

  for (const p of PHOTOS) {
    const file = path.join(config.imagesDir, `${p.slug}.jpg`);
    if (!fs.existsSync(file)) {
      log(`  ! 缺少图片文件 ${p.slug}.jpg，跳过`);
      skipped += 1;
      continue;
    }
    if (one('SELECT id FROM photo WHERE slug = ?', [p.slug])) continue;

    // 尺寸从真实文件读，不写死 —— 换过图之后数据也不会错
    const meta = await sharp(file).metadata();
    const lqipEntry = lqipMap[p.slug];
    const albumId = one('SELECT id FROM album WHERE slug = ?', [p.album])?.id ?? null;

    run(
      `INSERT INTO photo
        (album_id, slug, title, caption, alt_text, camera, lens, focal, aperture, shutter, iso,
         shot_date, place, series_no, file_base, width, height, aspect, bytes_full, lqip,
         is_featured, sort_order, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, '', ?,?,?,?,?,?,?,?, 'published')`,
      [
        albumId, p.slug, p.title, p.caption, p.alt,
        p.camera, p.lens, p.focal, p.aperture, p.shutter, p.iso,
        p.shotDate, p.place, p.slug,
        meta.width, meta.height,
        Number((meta.width / meta.height).toFixed(4)),
        fs.statSync(file).size,
        lqipEntry?.placeholder || '',
        p.featured ? 1 : 0,
        p.sort ?? 0,
      ]
    );
    photoCount += 1;
  }
  log(`  ✓ 照片 ${photoCount} 张${skipped ? `（跳过 ${skipped} 张缺文件）` : ''}`);

  // ── 相册封面 ──
  tx(() => {
    const covers = { portrait: 'portrait-window', landscape: 'land-mist', street: 'street-alley', still: 'still-cup' };
    for (const [albumSlug, photoSlug] of Object.entries(covers)) {
      run(
        `UPDATE album SET cover_photo_id = (SELECT id FROM photo WHERE slug = ?)
          WHERE slug = ? AND cover_photo_id IS NULL`,
        [photoSlug, albumSlug]
      );
    }
  });

  // ── 手记 ──
  let postCount = 0;
  for (const p of POSTS) {
    if (one('SELECT id FROM post WHERE slug = ?', [p.slug])) continue;

    const coverId = p.cover ? one('SELECT id FROM photo WHERE slug = ?', [p.cover])?.id ?? null : null;

    const result = run(
      `INSERT INTO post (slug, title, standfirst, body_md, cover_photo_id, category,
                         reading_time, status, is_featured, published_at)
       VALUES (?,?,?,?,?,?,?, 'published', ?, ?)`,
      [
        p.slug, p.title, p.standfirst, p.body, coverId, p.category,
        p.readingTime || 0, p.featured ? 1 : 0, p.publishedAt,
      ]
    );
    const postId = Number(result.lastInsertRowid);

    tx(() => {
      for (const name of p.tags || []) {
        run('INSERT OR IGNORE INTO tag (name) VALUES (?)', [name]);
        const tag = one('SELECT id FROM tag WHERE name = ?', [name]);
        if (tag) run('INSERT OR IGNORE INTO post_tag (post_id, tag_id) VALUES (?, ?)', [postId, tag.id]);
      }
    });
    postCount += 1;
  }
  log(`  ✓ 手记 ${postCount} 篇`);

  // ── 器材与履历 ──
  tx(() => {
    if (!one('SELECT id FROM gear LIMIT 1')) {
      GEAR.forEach(([role, detail], i) =>
        run('INSERT INTO gear (role, detail, sort_order) VALUES (?, ?, ?)', [role, detail, i])
      );
    }
    if (!one('SELECT id FROM milestone LIMIT 1')) {
      MILESTONES.forEach(([year, title, detail], i) =>
        run('INSERT INTO milestone (year, title, detail, sort_order) VALUES (?, ?, ?, ?)', [
          year, title, detail, i,
        ])
      );
    }
  });
  log(`  ✓ 器材 ${GEAR.length} 条、履历 ${MILESTONES.length} 条`);

  return { albums: ALBUMS.length, photos: photoCount, posts: postCount };
}

// 直接运行
if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  console.log('\n开始写入种子数据…\n');
  seed().then((r) => {
    console.log(`\n完成：${r.photos} 张照片、${r.albums} 个相册、${r.posts} 篇手记。`);
    console.log('接下来重建 LQIP 样式表：npm run regen\n');
  });
}
