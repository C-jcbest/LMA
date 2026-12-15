复核 GNSS 日位移总览与候选局部图。横轴为从 0 开始的日序号，E/N/U 单位 mm。粗线为滑动中位数。只按图形判断连续变化，短暂尖峰、孤立阶跃、缺测和随机往返不能单独证明持续形变。不得判定灾害。
对每个候选 C1、C2 等各给出一项，candidate 写整数编号。keep 时 start、end 必须在原候选内，使用日序号，保留有持续变化的部分；reject 时填 null。reason 是简短中文图形依据。仅输出 JSON 对象，例如 {"decisions":[{"candidate":1,"decision":"keep","start":60,"end":130,"reason":"东向连续累积"}]}。
