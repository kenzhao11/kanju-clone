# 苹果CMS v10 兼容接口本地 curl 验收（2026-12-18）

工作树：`C:/Users/kenzh/Documents/worktrees/kanju-maccms-api`，分支 `feat/maccms-api`。密钥统一用 `***` 表示。

## ac=list
```json
{
  "code": 1,
  "msg": "数据列表",
  "page": 1,
  "pagecount": 2,
  "limit": 60,
  "total": 65
}
class: [{"type_id": 1, "type_name": "电视剧"}, {"type_id": 2, "type_name": "电影"}, {"type_id": 3, "type_name": "动漫"}, {"type_id": 4, "type_name": "综艺"}]
list[0]: {"vod_id": "av_san", "vod_name": "三体", "vod_pic": "https://img.example/av_san.jpg", "vod_remarks": "全2集", "vod_year": "2024", "vod_area": "中国大陆", "vod_lang": "国语", "vod_actor": "演员甲,演员乙", "vod_director": "导演甲", "vod_content": "简介-三体", "vod_total": 2, "vod_time": "2026-12-18T15:42:38.537Z", "type_id": 1, "type_name": "电视剧"}
```

## 分类翻页 t=1&pg=2
```json
{
  "page": 2,
  "pagecount": 2,
  "limit": 60,
  "total": 62
}
list: ["剧集57", "剧集59"]
```

## 搜索 wd=三体
```json
total: 2
list: ["三体", "三体"]
```

## ac=detail&ids=av_san
```json
{
  "vod_id": "av_san",
  "vod_name": "三体",
  "vod_pic": "https://img.example/av_san.jpg",
  "vod_remarks": "全2集",
  "vod_year": "2024",
  "vod_area": "中国大陆",
  "vod_actor": "演员甲,演员乙",
  "vod_director": "导演甲",
  "vod_content": "简介-三体",
  "type_name": "电视剧",
  "vod_play_from": "默认$$$1080P-官方S$$$红牛资源"
}
vod_play_url: 第1集$http://127.0.0.1:8867/tv/***/play/av_san/0/default.m3u8#第2集$http://127.0.0.1:8867/tv/***/play/av_san/1/default.m3u8$$$第1集$http://127.0.0.1:8867/tv/***/play/av_san/0/bytevod-lv3%7C1080P-%E5%AE%98%E6%96%B9S.mp4#第2集$http://127.0.0.1:8867/tv/***/play/av_san/1/bytevod-lv3%7C1080P-%E5%AE%98%E6%96%B9S.mp4$$$第1集$http://127.0.0.1:8867/tv/***/play/av_san/0/hongniu%7C%E7%BA%A2%E7%89%9B%E8%B5%84%E6%BA%90.m3u8
```

## play 302
```
HTTP/1.1 302 Found
Location: https://media.example/san-hongniu-1.m3u8
```

## 错误密钥
```json
{
  "list": [],
  "total": 0,
  "tvbox": {
    "sites": []
  },
  "play": {
    "error": "forbidden"
  }
}
```

## tvbox.json（本地地址，真实部署为正式/staging 域名）
```json
{
  "sites": [
    {
      "key": "apu",
      "name": "阿噗影视",
      "type": 1,
      "searchable": 1,
      "quickSearch": 1,
      "api": "http://127.0.0.1:8867/tv/***/api.php/provide/vod"
    }
  ]
}
```
