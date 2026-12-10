/** 模型、音色与风格素材目录（服务端和前端共用，通过 /api/bootstrap 下发）。 */

export const MODELS = [
  {
    id: 'mimo-v2.5-tts',
    name: '预置音色',
    short: 'Preset',
    desc: '内置精品音色，支持唱歌、情绪与方言标签',
    supportsStream: true,
    supportsVoice: true,
  },
  {
    id: 'mimo-v2.5-tts-voicedesign',
    name: '音色设计',
    short: 'Design',
    desc: '用一段文字描述，从零生成全新音色',
    supportsStream: true,
    supportsVoice: false,
  },
  {
    id: 'mimo-v2.5-tts-voiceclone',
    name: '音色克隆',
    short: 'Clone',
    desc: '上传几秒参考音频，复刻真人音色',
    supportsStream: true,
    supportsVoice: false,
  },
];

export const VOICES = [
  { id: 'mimo_default', name: 'MiMo 默认', lang: '随集群', gender: '自动', desc: '中国集群为冰糖，其他集群为 Mia' },
  { id: '冰糖', name: '冰糖', lang: '中文', gender: '女', desc: '活泼少女' },
  { id: '茉莉', name: '茉莉', lang: '中文', gender: '女', desc: '知性女声' },
  { id: '苏打', name: '苏打', lang: '中文', gender: '男', desc: '阳光少年' },
  { id: '白桦', name: '白桦', lang: '中文', gender: '男', desc: '成熟男声' },
  { id: 'Mia', name: 'Mia', lang: '英文', gender: '女', desc: 'Lively girl' },
  { id: 'Chloe', name: 'Chloe', lang: '英文', gender: '女', desc: 'Sweet & dreamy' },
  { id: 'Milo', name: 'Milo', lang: '英文', gender: '男', desc: 'Sunny boy' },
  { id: 'Dean', name: 'Dean', lang: '英文', gender: '男', desc: 'Steady & gentle' },
];


/** 点击即填入「风格指令」的自然语言示例。 */
export const INSTRUCTION_PRESETS = [
  { label: '温柔深情', text: '温柔、深情，语速稍慢，尾音轻轻收住，像在耳边说话。' },
  { label: '兴奋报喜', text: '轻快上扬，语速略快，带着按捺不住的兴奋和一点小骄傲。' },
  { label: '低沉旁白', text: '低沉磁性，语速平稳，句尾略有停顿，纪录片旁白的质感。' },
  { label: '慵懒困倦', text: '慵懒、含糊，语速拖慢，像刚睡醒还没完全清醒。' },
  { label: '新闻播报', text: '新闻播报腔，字正腔圆，中气十足，节奏稳定不拖泥带水。' },
  { label: '压低密谋', text: '压低声音，气声较多，像在说一件不能让别人听见的事。' },
  { label: '强忍哽咽', text: '声音微微发颤，努力克制哭腔，说完整句后轻轻吸一口气。' },
  { label: '东北话', text: '东北口音，爽朗热情，语速快，尾音上扬。' },
];

/** 文本内联标签（放在 assistant 的正文里）。 */
export const INLINE_TAGS = [
  { label: '开心', tag: '(开心)' },
  { label: '悲伤', tag: '(悲伤)' },
  { label: '温柔', tag: '(温柔)' },
  { label: '冷漠', tag: '(冷漠)' },
  { label: '慵懒', tag: '(慵懒)' },
  { label: '俏皮', tag: '(俏皮)' },
  { label: '磁性', tag: '(磁性)' },
  { label: '沙哑', tag: '(沙哑)' },
  { label: '唱歌', tag: '(唱歌)' },
  { label: '粤语', tag: '(粤语)' },
  { label: '叹气', tag: '[叹气]' },
  { label: '深呼吸', tag: '[深呼吸]' },
  { label: '停顿', tag: '[停顿]' },
  { label: '轻笑', tag: '[轻笑]' },
  { label: '哽咽', tag: '[哽咽]' },
  { label: '小声', tag: '[小声]' },
];

export const VOICE_DESIGN_PRESETS = [
  { label: '清甜少女', text: '二十岁出头的年轻女性，音色清亮甜美，语速偏快，带着俏皮的笑意，像在跟朋友分享好消息。' },
  { label: '沧桑男声', text: '五十多岁的男性，嗓音低沉沙哑，语速缓慢，像一位经历很多的长者在讲过去的故事。' },
  { label: '深夜电台', text: '年轻女声，气声柔和贴近耳边，语速很慢，像深夜电台主播在单独对你说晚安。' },
  { label: '新闻主播', text: '三十五岁左右的男性新闻主播，声音厚实、共鸣饱满，吐字清晰，节奏稳定有力。' },
  { label: 'ASMR 耳语', text: '年轻女性，极近距离的耳畔轻语，能听到自然的呼吸与轻微的唇齿声，语速非常慢，令人放松。' },
];

export const SAMPLE_TEXT = {
  'mimo-v2.5-tts': '(温柔)晚上好，欢迎收听今晚的节目。[停顿]窗外的雨下了一整天，城市终于安静下来。',
  'mimo-v2.5-tts-voicedesign': '你好呀，我是刚刚被设计出来的声音。希望这个音色，能刚好落在你喜欢的那个频率上。',
  'mimo-v2.5-tts-voiceclone': '这是一段用你的声音合成的测试音频。如果听起来自然，就说明音色复刻成功了。',
};

export const LIMITS = {
  maxTextChars: 8000,
  segmentChars: 500,
  maxInstructionChars: 4000,
  maxSampleBase64: 10 * 1024 * 1024,
  // 前端 data URL 的 base64 会膨胀约 4/3，32MB 请求体大约对应 24MB 原始文件
  maxUploadBytes: 24 * 1024 * 1024,
  maxBodyBytes: 32 * 1024 * 1024,
};
