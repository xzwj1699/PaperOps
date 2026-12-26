export type MathSymbolCategory =
  | 'recent'
  | 'greek'
  | 'ops'
  | 'sets'
  | 'arrows'
  | 'calculus'
  | 'formats'

export interface LatexSymbolItem {
  id: string
  cmd: string
  previewLatex: string
  keywords: string
  category: Exclude<MathSymbolCategory, 'recent'>
  pkg?: 'amsmath' | 'amssymb'
  wrap?: [string, string]
  cursorOffset?: number
}

const STORAGE_RECENT_KEY = 'paperops.recent_math_symbols'
const MAX_RECENT = 16

export function loadRecentSymbolIds(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT)
    }
  } catch {
    // ignore storage errors
  }
  return []
}

export function recordRecentSymbol(id: string): string[] {
  const prev = loadRecentSymbolIds()
  const next = [id, ...prev.filter((x) => x !== id)].slice(0, MAX_RECENT)
  try {
    localStorage.setItem(STORAGE_RECENT_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
  return next
}

export const MATH_SYMBOL_CATEGORIES: Array<{
  id: MathSymbolCategory
  labelZh: string
  labelEn: string
}> = [
  { id: 'recent', labelZh: '最近使用', labelEn: 'Recent' },
  { id: 'greek', labelZh: '希腊字母', labelEn: 'Greek' },
  { id: 'ops', labelZh: '关系与运算', labelEn: 'Relations & Ops' },
  { id: 'sets', labelZh: '集合与逻辑', labelEn: 'Sets & Logic' },
  { id: 'arrows', labelZh: '箭头', labelEn: 'Arrows' },
  { id: 'calculus', labelZh: '微积分与算符', labelEn: 'Calculus & Ops' },
  { id: 'formats', labelZh: '修饰与矩阵', labelEn: 'Formats & Matrices' },
]

export const LATEX_MATH_SYMBOLS: LatexSymbolItem[] = [
  // ─── Greek Letters (希腊字母) ───
  { id: 'alpha', cmd: '\\alpha', previewLatex: '\\alpha', keywords: 'alpha 阿尔法 希腊', category: 'greek' },
  { id: 'beta', cmd: '\\beta', previewLatex: '\\beta', keywords: 'beta 贝塔 希腊', category: 'greek' },
  { id: 'gamma', cmd: '\\gamma', previewLatex: '\\gamma', keywords: 'gamma 伽马 希腊', category: 'greek' },
  { id: 'delta', cmd: '\\delta', previewLatex: '\\delta', keywords: 'delta 德尔塔 希腊', category: 'greek' },
  { id: 'epsilon', cmd: '\\epsilon', previewLatex: '\\epsilon', keywords: 'epsilon 艾普西隆 误差', category: 'greek' },
  { id: 'varepsilon', cmd: '\\varepsilon', previewLatex: '\\varepsilon', keywords: 'varepsilon 艾普西隆 误差', category: 'greek' },
  { id: 'zeta', cmd: '\\zeta', previewLatex: '\\zeta', keywords: 'zeta 泽塔 希腊', category: 'greek' },
  { id: 'eta', cmd: '\\eta', previewLatex: '\\eta', keywords: 'eta 艾塔 学习率', category: 'greek' },
  { id: 'theta', cmd: '\\theta', previewLatex: '\\theta', keywords: 'theta 西塔 参数 角度', category: 'greek' },
  { id: 'vartheta', cmd: '\\vartheta', previewLatex: '\\vartheta', keywords: 'vartheta 西塔 变体', category: 'greek' },
  { id: 'kappa', cmd: '\\kappa', previewLatex: '\\kappa', keywords: 'kappa 卡帕 希腊', category: 'greek' },
  { id: 'lambda', cmd: '\\lambda', previewLatex: '\\lambda', keywords: 'lambda 拉姆达 特征值 权重', category: 'greek' },
  { id: 'mu', cmd: '\\mu', previewLatex: '\\mu', keywords: 'mu 缪 均值 微', category: 'greek' },
  { id: 'nu', cmd: '\\nu', previewLatex: '\\nu', keywords: 'nu 纽 频率', category: 'greek' },
  { id: 'xi', cmd: '\\xi', previewLatex: '\\xi', keywords: 'xi 克西 希腊', category: 'greek' },
  { id: 'pi', cmd: '\\pi', previewLatex: '\\pi', keywords: 'pi 派 圆周率', category: 'greek' },
  { id: 'rho', cmd: '\\rho', previewLatex: '\\rho', keywords: 'rho 柔 密度 相关系数', category: 'greek' },
  { id: 'sigma', cmd: '\\sigma', previewLatex: '\\sigma', keywords: 'sigma 西格玛 标准差 方差', category: 'greek' },
  { id: 'tau', cmd: '\\tau', previewLatex: '\\tau', keywords: 'tau 陶 阈值 时间', category: 'greek' },
  { id: 'phi', cmd: '\\phi', previewLatex: '\\phi', keywords: 'phi 斐 函数', category: 'greek' },
  { id: 'varphi', cmd: '\\varphi', previewLatex: '\\varphi', keywords: 'varphi 斐 变体', category: 'greek' },
  { id: 'chi', cmd: '\\chi', previewLatex: '\\chi', keywords: 'chi 卡方 希腊', category: 'greek' },
  { id: 'psi', cmd: '\\psi', previewLatex: '\\psi', keywords: 'psi 普西 波函数', category: 'greek' },
  { id: 'omega', cmd: '\\omega', previewLatex: '\\omega', keywords: 'omega 欧米伽 频率', category: 'greek' },
  { id: 'Gamma', cmd: '\\Gamma', previewLatex: '\\Gamma', keywords: 'Gamma 大写伽马', category: 'greek' },
  { id: 'Delta', cmd: '\\Delta', previewLatex: '\\Delta', keywords: 'Delta 大写德尔塔 增量 差值', category: 'greek' },
  { id: 'Theta', cmd: '\\Theta', previewLatex: '\\Theta', keywords: 'Theta 大写西塔 复杂度', category: 'greek' },
  { id: 'Lambda', cmd: '\\Lambda', previewLatex: '\\Lambda', keywords: 'Lambda 大写拉姆达', category: 'greek' },
  { id: 'Pi', cmd: '\\Pi', previewLatex: '\\Pi', keywords: 'Pi 大写派', category: 'greek' },
  { id: 'Sigma', cmd: '\\Sigma', previewLatex: '\\Sigma', keywords: 'Sigma 大写西格玛 协方差', category: 'greek' },
  { id: 'Phi', cmd: '\\Phi', previewLatex: '\\Phi', keywords: 'Phi 大写斐', category: 'greek' },
  { id: 'Psi', cmd: '\\Psi', previewLatex: '\\Psi', keywords: 'Psi 大写普西', category: 'greek' },
  { id: 'Omega', cmd: '\\Omega', previewLatex: '\\Omega', keywords: 'Omega 大写欧米伽 下界', category: 'greek' },

  // ─── Relations & Operators (关系与运算) ───
  { id: 'leq', cmd: '\\leq', previewLatex: '\\leq', keywords: 'leq le 小于等于 less equal', category: 'ops' },
  { id: 'geq', cmd: '\\geq', previewLatex: '\\geq', keywords: 'geq ge 大于等于 greater equal', category: 'ops' },
  { id: 'neq', cmd: '\\neq', previewLatex: '\\neq', keywords: 'neq ne 不等于 not equal', category: 'ops' },
  { id: 'approx', cmd: '\\approx', previewLatex: '\\approx', keywords: 'approx 约等于 近似 approximately', category: 'ops' },
  { id: 'equiv', cmd: '\\equiv', previewLatex: '\\equiv', keywords: 'equiv 恒等于 等价 equivalent', category: 'ops' },
  { id: 'sim', cmd: '\\sim', previewLatex: '\\sim', keywords: 'sim 相似 分布 tilde', category: 'ops' },
  { id: 'simeq', cmd: '\\simeq', previewLatex: '\\simeq', keywords: 'simeq 渐近等于 同构', category: 'ops' },
  { id: 'propto', cmd: '\\propto', previewLatex: '\\propto', keywords: 'propto 正比于 proportional', category: 'ops' },
  { id: 'll', cmd: '\\ll', previewLatex: '\\ll', keywords: 'll 远小于 much less', category: 'ops' },
  { id: 'gg', cmd: '\\gg', previewLatex: '\\gg', keywords: 'gg 远大于 much greater', category: 'ops' },
  { id: 'prec', cmd: '\\prec', previewLatex: '\\prec', keywords: 'prec 优于 前驱 precedes', category: 'ops' },
  { id: 'succ', cmd: '\\succ', previewLatex: '\\succ', keywords: 'succ 后继 succeeds', category: 'ops' },
  { id: 'preceq', cmd: '\\preceq', previewLatex: '\\preceq', keywords: 'preceq 偏序 半正定', category: 'ops' },
  { id: 'succeq', cmd: '\\succeq', previewLatex: '\\succeq', keywords: 'succeq 偏序 半正定', category: 'ops' },
  { id: 'triangleq', cmd: '\\triangleq', previewLatex: '\\triangleq', keywords: 'triangleq 定义为 defined as', category: 'ops', pkg: 'amssymb' },
  { id: 'pm', cmd: '\\pm', previewLatex: '\\pm', keywords: 'pm 正负号 误差 plus minus', category: 'ops' },
  { id: 'mp', cmd: '\\mp', previewLatex: '\\mp', keywords: 'mp 负正号 minus plus', category: 'ops' },
  { id: 'times', cmd: '\\times', previewLatex: '\\times', keywords: 'times 乘号 叉乘 维度', category: 'ops' },
  { id: 'cdot', cmd: '\\cdot', previewLatex: '\\cdot', keywords: 'cdot 点乘 中点 dot', category: 'ops' },
  { id: 'circ', cmd: '\\circ', previewLatex: '\\circ', keywords: 'circ 复合 圆圈 composition', category: 'ops' },
  { id: 'odot', cmd: '\\odot', previewLatex: '\\odot', keywords: 'odot 哈达玛积 逐元素乘 hadamard', category: 'ops' },
  { id: 'otimes', cmd: '\\otimes', previewLatex: '\\otimes', keywords: 'otimes 张量积 克罗内克积 tensor', category: 'ops' },
  { id: 'oplus', cmd: '\\oplus', previewLatex: '\\oplus', keywords: 'oplus 异或 直和 xor', category: 'ops' },
  { id: 'div', cmd: '\\div', previewLatex: '\\div', keywords: 'div 除号 divide', category: 'ops' },
  { id: 'ast', cmd: '\\ast', previewLatex: '\\ast', keywords: 'ast 星号 卷积 convolution', category: 'ops' },
  { id: 'star', cmd: '\\star', previewLatex: '\\star', keywords: 'star 五角星 最优', category: 'ops' },
  { id: 'dagger', cmd: '\\dagger', previewLatex: '\\dagger', keywords: 'dagger 共轭转置 剑号', category: 'ops' },
  { id: 'perp', cmd: '\\perp', previewLatex: '\\perp', keywords: 'perp 垂直 正交 独立 orthogonal', category: 'ops' },

  // ─── Sets & Logic (集合与逻辑) ───
  { id: 'in', cmd: '\\in', previewLatex: '\\in', keywords: 'in 属于 元素 member', category: 'sets' },
  { id: 'notin', cmd: '\\notin', previewLatex: '\\notin', keywords: 'notin 不属于 not in', category: 'sets' },
  { id: 'subset', cmd: '\\subset', previewLatex: '\\subset', keywords: 'subset 真子集 subset', category: 'sets' },
  { id: 'subseteq', cmd: '\\subseteq', previewLatex: '\\subseteq', keywords: 'subseteq 子集 包含于', category: 'sets' },
  { id: 'supset', cmd: '\\supset', previewLatex: '\\supset', keywords: 'supset 超集 superset', category: 'sets' },
  { id: 'supseteq', cmd: '\\supseteq', previewLatex: '\\supseteq', keywords: 'supseteq 包含 超集', category: 'sets' },
  { id: 'cup', cmd: '\\cup', previewLatex: '\\cup', keywords: 'cup 并集 union', category: 'sets' },
  { id: 'cap', cmd: '\\cap', previewLatex: '\\cap', keywords: 'cap 交集 intersection', category: 'sets' },
  { id: 'setminus', cmd: '\\setminus', previewLatex: '\\setminus', keywords: 'setminus 差集 去除 set difference', category: 'sets' },
  { id: 'emptyset', cmd: '\\emptyset', previewLatex: '\\emptyset', keywords: 'emptyset 空集 empty set', category: 'sets' },
  { id: 'varnothing', cmd: '\\varnothing', previewLatex: '\\varnothing', keywords: 'varnothing 空集 漂亮空集', category: 'sets', pkg: 'amssymb' },
  { id: 'forall', cmd: '\\forall', previewLatex: '\\forall', keywords: 'forall 任意 全称量词 for all', category: 'sets' },
  { id: 'exists', cmd: '\\exists', previewLatex: '\\exists', keywords: 'exists 存在 存在量词', category: 'sets' },
  { id: 'nexists', cmd: '\\nexists', previewLatex: '\\nexists', keywords: 'nexists 不存在', category: 'sets', pkg: 'amssymb' },
  { id: 'neg', cmd: '\\neg', previewLatex: '\\neg', keywords: 'neg 非 逻辑非 not', category: 'sets' },
  { id: 'land', cmd: '\\land', previewLatex: '\\land', keywords: 'land 与 逻辑与 and', category: 'sets' },
  { id: 'lor', cmd: '\\lor', previewLatex: '\\lor', keywords: 'lor 或 逻辑或 or', category: 'sets' },
  { id: 'top', cmd: '\\top', previewLatex: '\\top', keywords: 'top 转置 真 transpose', category: 'sets' },
  { id: 'bot', cmd: '\\bot', previewLatex: '\\bot', keywords: 'bot 假 底部 bottom', category: 'sets' },
  { id: 'vdash', cmd: '\\vdash', previewLatex: '\\vdash', keywords: 'vdash 推出 证明 proves', category: 'sets' },
  { id: 'models', cmd: '\\models', previewLatex: '\\models', keywords: 'models 满足 语义蕴含 satisfies', category: 'sets' },
  { id: 'bbR', cmd: '\\mathbb{R}', previewLatex: '\\mathbb{R}', keywords: 'real 实数集 R mathbb', category: 'sets', pkg: 'amssymb' },
  { id: 'bbN', cmd: '\\mathbb{N}', previewLatex: '\\mathbb{N}', keywords: 'natural 自然数 N mathbb', category: 'sets', pkg: 'amssymb' },
  { id: 'bbZ', cmd: '\\mathbb{Z}', previewLatex: '\\mathbb{Z}', keywords: 'integer 整数集 Z mathbb', category: 'sets', pkg: 'amssymb' },
  { id: 'bbE', cmd: '\\mathbb{E}', previewLatex: '\\mathbb{E}', keywords: 'expectation 期望 E mathbb', category: 'sets', pkg: 'amssymb' },
  { id: 'bbP', cmd: '\\mathbb{P}', previewLatex: '\\mathbb{P}', keywords: 'probability 概率 P mathbb', category: 'sets', pkg: 'amssymb' },
  { id: 'calO', cmd: '\\mathcal{O}', previewLatex: '\\mathcal{O}', keywords: 'big O 时间复杂度 渐近复杂度 mathcal', category: 'sets' },
  { id: 'calL', cmd: '\\mathcal{L}', previewLatex: '\\mathcal{L}', keywords: 'loss 损失函数 拉格朗日 L mathcal', category: 'sets' },

  // ─── Arrows (箭头) ───
  { id: 'to', cmd: '\\to', previewLatex: '\\to', keywords: 'to rightarrow 右箭头 趋近 映射', category: 'arrows' },
  { id: 'leftarrow', cmd: '\\leftarrow', previewLatex: '\\leftarrow', keywords: 'leftarrow 左箭头 赋值', category: 'arrows' },
  { id: 'leftrightarrow', cmd: '\\leftrightarrow', previewLatex: '\\leftrightarrow', keywords: 'leftrightarrow 双向箭头', category: 'arrows' },
  { id: 'Rightarrow', cmd: '\\Rightarrow', previewLatex: '\\Rightarrow', keywords: 'Rightarrow 蕴含 推出 implies', category: 'arrows' },
  { id: 'Leftarrow', cmd: '\\Leftarrow', previewLatex: '\\Leftarrow', keywords: 'Leftarrow 反向推出', category: 'arrows' },
  { id: 'Leftrightarrow', cmd: '\\Leftrightarrow', previewLatex: '\\Leftrightarrow', keywords: 'Leftrightarrow 当且仅当 iff 等价', category: 'arrows' },
  { id: 'mapsto', cmd: '\\mapsto', previewLatex: '\\mapsto', keywords: 'mapsto 映射到 maps to', category: 'arrows' },
  { id: 'hookrightarrow', cmd: '\\hookrightarrow', previewLatex: '\\hookrightarrow', keywords: 'hookrightarrow 嵌入 注入 embed', category: 'arrows' },
  { id: 'twoheadrightarrow', cmd: '\\twoheadrightarrow', previewLatex: '\\twoheadrightarrow', keywords: 'twoheadrightarrow 满射 surjection', category: 'arrows', pkg: 'amssymb' },
  { id: 'uparrow', cmd: '\\uparrow', previewLatex: '\\uparrow', keywords: 'uparrow 向上 增大 越高越好', category: 'arrows' },
  { id: 'downarrow', cmd: '\\downarrow', previewLatex: '\\downarrow', keywords: 'downarrow 向下 降低 越低越好', category: 'arrows' },
  { id: 'nearrow', cmd: '\\nearrow', previewLatex: '\\nearrow', keywords: 'nearrow 右上 递增', category: 'arrows' },
  { id: 'searrow', cmd: '\\searrow', previewLatex: '\\searrow', keywords: 'searrow 右下 递减', category: 'arrows' },
  { id: 'xrightarrow', cmd: '\\xrightarrow{}', previewLatex: '\\xrightarrow{f}', keywords: 'xrightarrow 带标注箭头', category: 'arrows', pkg: 'amsmath', wrap: ['\\xrightarrow{', '}'] },

  // ─── Calculus & Operators (微积分与算符) ───
  { id: 'sum', cmd: '\\sum_{i=1}^{n}', previewLatex: '\\sum_{i=1}^{n}', keywords: 'sum 求和 连加 sigma', category: 'calculus' },
  { id: 'prod', cmd: '\\prod_{i=1}^{n}', previewLatex: '\\prod_{i=1}^{n}', keywords: 'prod 连乘 乘积 product', category: 'calculus' },
  { id: 'int', cmd: '\\int_{a}^{b}', previewLatex: '\\int_{a}^{b}', keywords: 'int 积分 integral', category: 'calculus' },
  { id: 'iint', cmd: '\\iint', previewLatex: '\\iint', keywords: 'iint 二重积分', category: 'calculus', pkg: 'amsmath' },
  { id: 'oint', cmd: '\\oint', previewLatex: '\\oint', keywords: 'oint 环路积分 曲线积分', category: 'calculus' },
  { id: 'lim', cmd: '\\lim_{n \\to \\infty}', previewLatex: '\\lim_{n \\to \\infty}', keywords: 'lim 极限 limit', category: 'calculus' },
  { id: 'sup', cmd: '\\sup', previewLatex: '\\sup', keywords: 'sup 上确界 supremum', category: 'calculus' },
  { id: 'inf', cmd: '\\inf', previewLatex: '\\inf', keywords: 'inf 下确界 infimum', category: 'calculus' },
  { id: 'argmin', cmd: '\\arg\\min_{x}', previewLatex: '\\arg\\min_{x}', keywords: 'argmin 最小化参数 优化', category: 'calculus', pkg: 'amsmath' },
  { id: 'argmax', cmd: '\\arg\\max_{x}', previewLatex: '\\arg\\max_{x}', keywords: 'argmax 最大化参数 优化', category: 'calculus', pkg: 'amsmath' },
  { id: 'partial', cmd: '\\partial', previewLatex: '\\partial', keywords: 'partial 偏导数 偏微分', category: 'calculus' },
  { id: 'nabla', cmd: '\\nabla', previewLatex: '\\nabla', keywords: 'nabla 梯度 散度 gradient', category: 'calculus' },
  { id: 'infty', cmd: '\\infty', previewLatex: '\\infty', keywords: 'infty 无穷大 infinity', category: 'calculus' },
  { id: 'ell', cmd: '\\ell', previewLatex: '\\ell', keywords: 'ell 花体l 范数 损失', category: 'calculus' },
  { id: 'log', cmd: '\\log', previewLatex: '\\log', keywords: 'log 对数 logarithm', category: 'calculus' },
  { id: 'exp', cmd: '\\exp', previewLatex: '\\exp', keywords: 'exp 指数 exponential', category: 'calculus' },
  { id: 'bigcup', cmd: '\\bigcup_{i=1}^{n}', previewLatex: '\\bigcup_{i=1}^{n}', keywords: 'bigcup 大并集', category: 'calculus' },
  { id: 'bigcap', cmd: '\\bigcap_{i=1}^{n}', previewLatex: '\\bigcap_{i=1}^{n}', keywords: 'bigcap 大交集', category: 'calculus' },
  { id: 'bigoplus', cmd: '\\bigoplus', previewLatex: '\\bigoplus', keywords: 'bigoplus 大直和', category: 'calculus' },
  { id: 'bigotimes', cmd: '\\bigotimes', previewLatex: '\\bigotimes', keywords: 'bigotimes 大张量积', category: 'calculus' },

  // ─── Formats & Matrices (修饰与矩阵) ───
  { id: 'frac', cmd: '\\frac{}{}', previewLatex: '\\frac{a}{b}', keywords: 'frac 分数 分式 除法 fraction', category: 'formats', wrap: ['\\frac{', '}{}'] },
  { id: 'sqrt', cmd: '\\sqrt{}', previewLatex: '\\sqrt{x}', keywords: 'sqrt 根号 平方根 square root', category: 'formats', wrap: ['\\sqrt{', '}'] },
  { id: 'hat', cmd: '\\hat{}', previewLatex: '\\hat{x}', keywords: 'hat 尖帽 估计值 estimator', category: 'formats', wrap: ['\\hat{', '}'] },
  { id: 'tilde', cmd: '\\tilde{}', previewLatex: '\\tilde{x}', keywords: 'tilde 波浪号 近似', category: 'formats', wrap: ['\\tilde{', '}'] },
  { id: 'bar', cmd: '\\bar{}', previewLatex: '\\bar{x}', keywords: 'bar 上划线 均值 mean', category: 'formats', wrap: ['\\bar{', '}'] },
  { id: 'vec', cmd: '\\vec{}', previewLatex: '\\vec{v}', keywords: 'vec 向量 箭头 vector', category: 'formats', wrap: ['\\vec{', '}'] },
  { id: 'dot', cmd: '\\dot{}', previewLatex: '\\dot{x}', keywords: 'dot 一阶导数 点 derivative', category: 'formats', wrap: ['\\dot{', '}'] },
  { id: 'overline', cmd: '\\overline{}', previewLatex: '\\overline{AB}', keywords: 'overline 长上划线 补集 共轭', category: 'formats', wrap: ['\\overline{', '}'] },
  { id: 'mathbf', cmd: '\\mathbf{}', previewLatex: '\\mathbf{x}', keywords: 'mathbf 粗体向量 矩阵 bold', category: 'formats', wrap: ['\\mathbf{', '}'] },
  { id: 'mathcal', cmd: '\\mathcal{}', previewLatex: '\\mathcal{X}', keywords: 'mathcal 花体 集合 calligraphy', category: 'formats', wrap: ['\\mathcal{', '}'] },
  { id: 'mathbb', cmd: '\\mathbb{}', previewLatex: '\\mathbb{R}', keywords: 'mathbb 黑板粗体 数集 blackboard', category: 'formats', pkg: 'amssymb', wrap: ['\\mathbb{', '}'] },
  { id: 'text', cmd: '\\text{}', previewLatex: '\\text{if}', keywords: 'text 公式内文本 罗马体', category: 'formats', pkg: 'amsmath', wrap: ['\\text{', '}'] },
  { id: 'norm', cmd: '\\| \\|', previewLatex: '\\|x\\|_2', keywords: 'norm 范数 双竖线 L2', category: 'formats', wrap: ['\\|', '\\|_2'] },
  { id: 'inner', cmd: '\\langle , \\rangle', previewLatex: '\\langle u, v \\rangle', keywords: 'inner product 内积 尖括号', category: 'formats', wrap: ['\\langle ', ', \\rangle'] },
  { id: 'paren', cmd: '\\left( \\right)', previewLatex: '\\left( x \\right)', keywords: 'left right 自适应括号 parentheses', category: 'formats', wrap: ['\\left(', '\\right)'] },
  { id: 'binom', cmd: '\\binom{}{}', previewLatex: '\\binom{n}{k}', keywords: 'binom 组合数 二项式系数 choose', category: 'formats', pkg: 'amsmath', wrap: ['\\binom{', '}{}'] },
  {
    id: 'pmatrix',
    cmd: '\\begin{pmatrix}\n  a & b \\\\\n  c & d\n\\end{pmatrix}',
    previewLatex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}',
    keywords: 'pmatrix 圆括号矩阵 matrix',
    category: 'formats',
    pkg: 'amsmath',
  },
  {
    id: 'bmatrix',
    cmd: '\\begin{bmatrix}\n  a & b \\\\\n  c & d\n\\end{bmatrix}',
    previewLatex: '\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}',
    keywords: 'bmatrix 方括号矩阵 matrix',
    category: 'formats',
    pkg: 'amsmath',
  },
  {
    id: 'cases',
    cmd: '\\begin{cases}\n  x, & \\text{if } x \\geq 0 \\\\\n  0, & \\text{otherwise}\n\\end{cases}',
    previewLatex: '\\begin{cases} x & x\\ge 0 \\\\ 0 & \\text{else} \\end{cases}',
    keywords: 'cases 分段函数 大括号 piecewise',
    category: 'formats',
    pkg: 'amsmath',
  },
  {
    id: 'aligned',
    cmd: '\\begin{aligned}\n  a &= b + c \\\\\n    &= d\n\\end{aligned}',
    previewLatex: '\\begin{aligned} a &= b \\\\ &= c \\end{aligned}',
    keywords: 'aligned 多行对齐公式 align',
    category: 'formats',
    pkg: 'amsmath',
  },
]
