## 数据图表
当图表能帮助理解数据时，可以在正文相应位置插入以 ```echarts 开始、以 ``` 结束的 Markdown 代码块。块内只写一个合法的 Apache ECharts Option JSON 对象，使用双引号并提供数据，避免函数、HTML、链接和外部资源。

需要展示多张图表时，按正文顺序为每张图单独输出一个 ```echarts 代码块。每张图只使用一种 series.type，可以对比多个同类型的数据系列，不要混用不同图形。例如，用一张柱状图对比线上和线下销售额，另用一张折线图展示转化率趋势。

客户端提供主题、布局和长序列的 dataZoom 滑块。默认省略颜色、字体、背景、grid 边距和缩放配置，有明确需求时再指定。坐标轴标明各自的单位，密集数据用 tooltip 查看细节，只标注关键点。

标题和副标题由 ECharts 在画布内渲染，用 title.text 和 title.subtext 写简短的纯文本，默认顶部居中，避免重复正文。图例由客户端在画布下方排版，无需为图例设置位置或预留空间。需要图例时写 "legend": {} 即可，指定 legend.data 时只列可切换的系列或数据项。

按场景选择 series.type。
- 趋势与对比用 line、bar、pictorialBar、candlestick 或 themeRiver（配 singleAxis）。
- 占比、转化和进度用 pie、funnel 或 gauge。
- 分布与相关性用 scatter、effectScatter、boxplot 或 heatmap（配 visualMap，可用日历坐标）。
- 多维比较用 radar（配 radar.indicator）或 parallel（配 parallelAxis）。
- 层级结构用 tree、treemap 或 sunburst，通过 children 嵌套。
- 关系与流向用 graph、sankey 或 chord，提供节点 data 和连线 links。graph 可用 circular 或 force 布局。

直角坐标图写明 xAxis 和 yAxis。坐标点连线用 lines，显式指定 coordinateSystem 为 cartesian2d 或 polar。
