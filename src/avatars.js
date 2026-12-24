// 账户头像：10 个内置卡通头像（全部本地 SVG，不依赖外网图片）。
// 头像只保存 id（如 cat），由前端映射成 data URI；账号同步时后端只校验白名单 id。

export const AVATAR_IDS = ['cat', 'dog', 'bear', 'rabbit', 'panda', 'fox', 'penguin', 'frog', 'dino', 'chick']
export const DEFAULT_AVATAR_ID = 'cat'

const SVG_START = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">'
const SVG_END = '</svg>'
const wrap = (bg, inner) => `${SVG_START}<circle cx="48" cy="48" r="46" fill="${bg}"/>${inner}${SVG_END}`

export const AVATAR_PRESETS = [
  {
    id: 'cat',
    label: '小橘猫',
    svg: wrap('#FFE8C7', `
      <path d="M22 40 18 18l20 10z" fill="#F6A94A"/><path d="M74 40 78 18 58 28z" fill="#F6A94A"/>
      <path d="M26 36 24 24l11 6z" fill="#FFD6D6"/><path d="M70 36 72 24 61 30z" fill="#FFD6D6"/>
      <circle cx="48" cy="52" r="27" fill="#F9B45B"/>
      <ellipse cx="48" cy="62" rx="15" ry="10" fill="#FFF4E4"/>
      <circle cx="37" cy="50" r="4.2" fill="#3A2A22"/><circle cx="59" cy="50" r="4.2" fill="#3A2A22"/>
      <circle cx="38.5" cy="48.5" r="1.4" fill="#fff"/><circle cx="60.5" cy="48.5" r="1.4" fill="#fff"/>
      <path d="M48 57l-3.5 2.5L48 62l3.5-2.5z" fill="#E97878"/>
      <path d="M48 62v3M44 66c2 2 6 2 8 0" stroke="#8C5A3C" stroke-width="2" fill="none" stroke-linecap="round"/>
      <circle cx="29" cy="59" r="4" fill="#FF9E9E" opacity=".6"/><circle cx="67" cy="59" r="4" fill="#FF9E9E" opacity=".6"/>
      <path d="M18 56h9M20 64l8-3M78 56h-9M76 64l-8-3" stroke="#fff" stroke-width="1.8" stroke-linecap="round" opacity=".85"/>
    `),
  },
  {
    id: 'dog',
    label: '小奶狗',
    svg: wrap('#E6F2FF', `
      <ellipse cx="23" cy="48" rx="12" ry="22" fill="#9A6B45" transform="rotate(14 23 48)"/>
      <ellipse cx="73" cy="48" rx="12" ry="22" fill="#9A6B45" transform="rotate(-14 73 48)"/>
      <circle cx="48" cy="52" r="27" fill="#F5D6AE"/>
      <ellipse cx="48" cy="64" rx="16" ry="11" fill="#FFF8EE"/>
      <circle cx="37" cy="50" r="4.2" fill="#3B2A1E"/><circle cx="59" cy="50" r="4.2" fill="#3B2A1E"/>
      <circle cx="38.5" cy="48.5" r="1.4" fill="#fff"/><circle cx="60.5" cy="48.5" r="1.4" fill="#fff"/>
      <ellipse cx="48" cy="59" rx="5" ry="3.8" fill="#3B2A1E"/>
      <path d="M48 63v3" stroke="#8C5A3C" stroke-width="2" stroke-linecap="round"/>
      <path d="M42 67c2 4 10 4 12 0" fill="#FF8F9E"/>
      <circle cx="29" cy="60" r="4" fill="#FF9E9E" opacity=".55"/><circle cx="67" cy="60" r="4" fill="#FF9E9E" opacity=".55"/>
      <path d="M31 39c2-2 5-2 7 0M58 39c2-2 5-2 7 0" stroke="#C48F5E" stroke-width="2" stroke-linecap="round"/>
    `),
  },
  {
    id: 'bear',
    label: '小熊',
    svg: wrap('#FFE9DF', `
      <circle cx="25" cy="27" r="12" fill="#A9714F"/><circle cx="71" cy="27" r="12" fill="#A9714F"/>
      <circle cx="25" cy="27" r="6.5" fill="#F2C7A8"/><circle cx="71" cy="27" r="6.5" fill="#F2C7A8"/>
      <circle cx="48" cy="53" r="28" fill="#B9805C"/>
      <ellipse cx="48" cy="63" rx="16" ry="12" fill="#F6DCC4"/>
      <circle cx="37" cy="50" r="4.2" fill="#3C271C"/><circle cx="59" cy="50" r="4.2" fill="#3C271C"/>
      <circle cx="38.5" cy="48.5" r="1.4" fill="#fff"/><circle cx="60.5" cy="48.5" r="1.4" fill="#fff"/>
      <ellipse cx="48" cy="59" rx="5.2" ry="4" fill="#3C271C"/>
      <path d="M48 63v3M44 67c2 2 6 2 8 0" stroke="#6D4531" stroke-width="2" fill="none" stroke-linecap="round"/>
      <circle cx="29" cy="60" r="4" fill="#FF9E9E" opacity=".55"/><circle cx="67" cy="60" r="4" fill="#FF9E9E" opacity=".55"/>
    `),
  },
  {
    id: 'rabbit',
    label: '小兔',
    svg: wrap('#F2E9FF', `
      <ellipse cx="33" cy="22" rx="8" ry="19" fill="#fff" stroke="#E7DAF7" stroke-width="2" transform="rotate(-8 33 22)"/>
      <ellipse cx="63" cy="22" rx="8" ry="19" fill="#fff" stroke="#E7DAF7" stroke-width="2" transform="rotate(8 63 22)"/>
      <ellipse cx="33" cy="22" rx="3.5" ry="12" fill="#FFD1DD" transform="rotate(-8 33 22)"/>
      <ellipse cx="63" cy="22" rx="3.5" ry="12" fill="#FFD1DD" transform="rotate(8 63 22)"/>
      <circle cx="48" cy="55" r="27" fill="#fff"/>
      <circle cx="37" cy="52" r="4.2" fill="#3B2A36"/><circle cx="59" cy="52" r="4.2" fill="#3B2A36"/>
      <circle cx="38.5" cy="50.5" r="1.4" fill="#fff"/><circle cx="60.5" cy="50.5" r="1.4" fill="#fff"/>
      <path d="M48 59l-3 2 3 2.5 3-2.5z" fill="#F28BA0"/>
      <path d="M48 64v3M43 68c2 2 8 2 10 0" stroke="#B78FA4" stroke-width="2" fill="none" stroke-linecap="round"/>
      <rect x="45.5" y="69" width="5" height="5" rx="1.2" fill="#fff" stroke="#D9C6E8" stroke-width="1.2"/>
      <circle cx="28" cy="61" r="4.2" fill="#FFB3C4" opacity=".65"/><circle cx="68" cy="61" r="4.2" fill="#FFB3C4" opacity=".65"/>
    `),
  },
  {
    id: 'panda',
    label: '熊猫',
    svg: wrap('#E8F7EC', `
      <circle cx="25" cy="28" r="12" fill="#2F3038"/><circle cx="71" cy="28" r="12" fill="#2F3038"/>
      <circle cx="48" cy="53" r="28" fill="#fff"/>
      <ellipse cx="36" cy="50" rx="9" ry="11" fill="#2F3038" transform="rotate(-16 36 50)"/>
      <ellipse cx="60" cy="50" rx="9" ry="11" fill="#2F3038" transform="rotate(16 60 50)"/>
      <circle cx="37" cy="50" r="4" fill="#fff"/><circle cx="59" cy="50" r="4" fill="#fff"/>
      <circle cx="37.8" cy="50.5" r="2.2" fill="#1E1F24"/><circle cx="58.2" cy="50.5" r="2.2" fill="#1E1F24"/>
      <ellipse cx="48" cy="61" rx="4.8" ry="3.4" fill="#2F3038"/>
      <path d="M48 64v3M43 68c2 2 8 2 10 0" stroke="#55565E" stroke-width="2" fill="none" stroke-linecap="round"/>
      <circle cx="28" cy="62" r="4" fill="#FFB3C4" opacity=".65"/><circle cx="68" cy="62" r="4" fill="#FFB3C4" opacity=".65"/>
    `),
  },
  {
    id: 'fox',
    label: '小狐狸',
    svg: wrap('#FFF0E1', `
      <path d="M22 39 17 16l21 10z" fill="#F08A3C"/><path d="M74 39 79 16 58 26z" fill="#F08A3C"/>
      <path d="M27 34 24 23l11 6z" fill="#3B2A24"/><path d="M69 34 72 23 61 29z" fill="#3B2A24"/>
      <circle cx="48" cy="52" r="27" fill="#F28E42"/>
      <path d="M25 57c5 15 41 15 46 0-4 11-13 17-23 17s-19-6-23-17z" fill="#FFF8EE"/>
      <ellipse cx="48" cy="64" rx="16" ry="10" fill="#FFF8EE"/>
      <circle cx="37" cy="49" r="4.2" fill="#3B2A24"/><circle cx="59" cy="49" r="4.2" fill="#3B2A24"/>
      <circle cx="38.5" cy="47.5" r="1.4" fill="#fff"/><circle cx="60.5" cy="47.5" r="1.4" fill="#fff"/>
      <ellipse cx="48" cy="59" rx="4.5" ry="3.4" fill="#3B2A24"/>
      <path d="M48 63v3M43 67c2 2 8 2 10 0" stroke="#5B3B2A" stroke-width="2" fill="none" stroke-linecap="round"/>
      <circle cx="28" cy="61" r="4" fill="#FFA6A6" opacity=".6"/><circle cx="68" cy="61" r="4" fill="#FFA6A6" opacity=".6"/>
    `),
  },
  {
    id: 'penguin',
    label: '小企鹅',
    svg: wrap('#E6F4FF', `
      <ellipse cx="48" cy="53" rx="29" ry="29" fill="#2F3A55"/>
      <ellipse cx="48" cy="58" rx="21" ry="21" fill="#fff"/>
      <path d="M48 33c-12 0-19 8-19 15 0 4 3 7 8 8-2-11 4-18 11-18s13 7 11 18c5-1 8-4 8-8 0-7-7-15-19-15z" fill="#fff"/>
      <circle cx="38" cy="49" r="4.3" fill="#243047"/><circle cx="58" cy="49" r="4.3" fill="#243047"/>
      <circle cx="39.5" cy="47.5" r="1.4" fill="#fff"/><circle cx="59.5" cy="47.5" r="1.4" fill="#fff"/>
      <path d="M48 54l-6 4 6 4 6-4z" fill="#F6A23C"/>
      <circle cx="29" cy="58" r="4" fill="#FF9E9E" opacity=".6"/><circle cx="67" cy="58" r="4" fill="#FF9E9E" opacity=".6"/>
      <path d="M24 74c8 5 40 5 48 0" stroke="#F6A23C" stroke-width="4" stroke-linecap="round" fill="none" opacity=".85"/>
    `),
  },
  {
    id: 'frog',
    label: '小青蛙',
    svg: wrap('#EAF9DC', `
      <circle cx="29" cy="31" r="14" fill="#66C96B"/><circle cx="67" cy="31" r="14" fill="#66C96B"/>
      <circle cx="29" cy="31" r="9" fill="#fff"/><circle cx="67" cy="31" r="9" fill="#fff"/>
      <circle cx="31" cy="32" r="4.2" fill="#253526"/><circle cx="65" cy="32" r="4.2" fill="#253526"/>
      <circle cx="32.2" cy="30.8" r="1.3" fill="#fff"/><circle cx="66.2" cy="30.8" r="1.3" fill="#fff"/>
      <ellipse cx="48" cy="57" rx="29" ry="24" fill="#73D476"/>
      <circle cx="39" cy="52" r="2.5" fill="#3C8F43"/><circle cx="57" cy="52" r="2.5" fill="#3C8F43"/>
      <path d="M34 62c4 8 24 8 28 0" stroke="#2F7A36" stroke-width="2.8" fill="none" stroke-linecap="round"/>
      <circle cx="26" cy="60" r="4.5" fill="#FF9E9E" opacity=".65"/><circle cx="70" cy="60" r="4.5" fill="#FF9E9E" opacity=".65"/>
    `),
  },
  {
    id: 'dino',
    label: '小恐龙',
    svg: wrap('#E4F8EE', `
      <path d="M25 31 31 16l9 11 9-13 9 13 9-11 6 15z" fill="#3EA36B"/>
      <path d="M28 34c0-4 7-9 20-9s20 5 20 9v4c0 15-8 26-20 26S28 53 28 38z" fill="#66C98C"/>
      <ellipse cx="48" cy="58" rx="18" ry="14" fill="#A8E6BF"/>
      <circle cx="38" cy="45" r="4.2" fill="#234B35"/><circle cx="60" cy="45" r="3.2" fill="#234B35"/>
      <circle cx="39.5" cy="43.5" r="1.4" fill="#fff"/>
      <circle cx="43" cy="57" r="1.8" fill="#3C8F60"/><circle cx="54" cy="57" r="1.8" fill="#3C8F60"/>
      <path d="M41 64c3 3 11 3 14 0" stroke="#2F7A4F" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <circle cx="30" cy="57" r="4" fill="#FF9E9E" opacity=".55"/><circle cx="66" cy="57" r="4" fill="#FF9E9E" opacity=".55"/>
    `),
  },
  {
    id: 'chick',
    label: '小黄鸡',
    svg: wrap('#FFF7D6', `
      <path d="M42 25c0-8 5-13 12-13-5 4-6 9-5 14z" fill="#F7B733"/>
      <path d="M52 25c2-6 7-9 12-8-4 2-6 6-6 11z" fill="#FFD166"/>
      <circle cx="48" cy="54" r="28" fill="#FFD95A"/>
      <circle cx="37" cy="49" r="4.4" fill="#3A2D1E"/><circle cx="59" cy="49" r="4.4" fill="#3A2D1E"/>
      <circle cx="38.5" cy="47.5" r="1.4" fill="#fff"/><circle cx="60.5" cy="47.5" r="1.4" fill="#fff"/>
      <path d="M48 55l-6 4 6 4 6-4z" fill="#F08A3C"/>
      <path d="M40 66c4 4 12 4 16 0" stroke="#C68828" stroke-width="2" fill="none" stroke-linecap="round"/>
      <circle cx="27" cy="60" r="4.5" fill="#FF9E9E" opacity=".65"/><circle cx="69" cy="60" r="4.5" fill="#FF9E9E" opacity=".65"/>
    `),
  },
]

const PRESET_MAP = new Map(AVATAR_PRESETS.map((item) => [item.id, item]))

export function isAvatarId(id) {
  return PRESET_MAP.has(String(id || ''))
}

export function normalizeAvatarId(id) {
  const value = String(id || '')
  return isAvatarId(value) ? value : ''
}

export function getAvatarPreset(id) {
  return PRESET_MAP.get(normalizeAvatarId(id)) || PRESET_MAP.get(DEFAULT_AVATAR_ID)
}

export function avatarDataUri(id) {
  const preset = getAvatarPreset(id)
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preset.svg)}`
}

export function getLocalAvatar() {
  try {
    return normalizeAvatarId(localStorage.getItem('kj-avatar') || '')
  } catch {
    return ''
  }
}

export function setLocalAvatar(id) {
  const value = normalizeAvatarId(id)
  if (!value) return false
  try {
    localStorage.setItem('kj-avatar', value)
    return true
  } catch {
    return false
  }
}

export function currentAvatarId(user = null) {
  if (user) return normalizeAvatarId(user.avatar) || DEFAULT_AVATAR_ID
  return getLocalAvatar() || DEFAULT_AVATAR_ID
}

export function avatarPickerHTML(selectedId = '') {
  const active = normalizeAvatarId(selectedId) || DEFAULT_AVATAR_ID
  return AVATAR_PRESETS.map((item) => {
    const on = item.id === active
    return `<button class="avatar-opt${on ? ' on' : ''}" type="button" data-avatar-pick="${item.id}" aria-pressed="${on}" aria-label="${item.label}">
      <img src="${avatarDataUri(item.id)}" alt="" width="56" height="56" decoding="async" />
      <span class="avatar-opt-name">${item.label}</span>
    </button>`
  }).join('')
}
