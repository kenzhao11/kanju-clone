-- v14：用户头像（保存 10 个内置卡通头像 id 之一；空串表示默认头像）
ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT '';
