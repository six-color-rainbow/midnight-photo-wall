# 双人照片墙独立后端

GitHub Pages 承载照片墙前端。Cloudflare Pages Functions 处理邮箱登录、照片读写和 GitHub 备份。部署目录为 `dist/`，其中只有 `_worker.js` 和 `_routes.json`。一套 D1 数据库即可保存账号、相片、题字、备份进度和加密后的 GitHub App 凭据。

## 部署到 Cloudflare Pages

1. 在 Cloudflare 创建 D1 数据库，并在 Workers & Pages 创建一个 Pages 项目。
2. 选择 Direct Upload，上传整个 `dist/` 目录。控制台也接受将两个文件直接放在根目录的 ZIP 包。记下得到的 `https://项目名.pages.dev` 域名。[Cloudflare Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)
3. 在项目的生产环境设置添加名为 `WALL_DB` 的 D1 绑定，并填写下表。保存后重新部署同一个目录，使绑定生效。数据表在首次使用时自动建立。[Pages 绑定](https://developers.cloudflare.com/pages/functions/bindings/)
4. 使用这个 `pages.dev` 源地址作为前端的 `PHOTO_WALL_API_ORIGIN`，重新构建并发布 GitHub Pages 前端。打开两条各自的邀请链接注册。
5. 在后端域名的 `/connect` 用照片墙主人的邮箱、密码登录，跟随 GitHub 页面安装应用，选择一个私有照片仓库。公开的前端仓库应只存放网页及字体。

| 生产环境变量 | 值 |
| --- | --- |
| PAGES_URL | GitHub Pages 照片墙的完整 HTTPS 网址，含仓库路径 |
| AUTH_PEPPER | 单独生成的随机密钥，至少 32 个字符，设置为 Secret |
| WALL_KEY | 单独生成的随机密钥，用于后端内部照片访问，设置为 Secret |
| BACKUP_CIPHER_KEY | 单独生成的随机密钥，用于加密 GitHub App 的私钥，设置为 Secret |
| OWNER_INVITE_HASH | 主人邀请令牌的 SHA-256，64 位十六进制 |
| GUEST_INVITE_HASH | 另一人邀请令牌的 SHA-256，64 位十六进制 |
| ARCHIVE_APP_CONFIG | 沿用已有 GitHub App 时填写 JSON，包含数字字段 `app_id`、`installation`、`repo_id` 和文本字段 `slug`、`repository`（值为 `用户名/仓库名`） |

已有独立账号的部署应保留 D1 数据库及其密钥。新部署为两个名额分别生成 32 个随机字节，以无填充 base64url 编码得到 43 个字符。对这 43 个字符的 UTF-8 文本计算 SHA-256。把摘要填入环境变量，分别将原令牌用于前端的 `#invite=` 链接。两条链接和密钥应只通过私密渠道保存或发送。

## 备份与存储

已有应用的主人可在 GitHub 应用设置的 Private keys 区域生成一把新私钥。在独立站的 `/connect` 登录后，选择下载的 `.pem` 文件并点击「连接私有照片仓库」。站点核对 GitHub 应用、安装、仓库及写入权限，再加密保存密钥。另一名成员使用照片墙时只需自己的邮箱和密码。

上传成功后，相片在 D1 已可读取。绑定 GitHub 后，后台将图片和题字提交至私有仓库。出现临时错误时，待办记录保存在 D1。手动刷新有待备份照片的照片墙会触发下一批重试，失败的写入通常等待至少一分钟。绑定仓库也会立即重试。删除会隐藏墙上的照片，随后清理数据库数据和私有仓库当前分支中的文件，Git 以往的提交仍保留文件历史。

同一脚本也导出原有的 Worker 定时处理函数。部署成具有相同绑定的 Cloudflare Worker 时可按需配置 Cron Triggers，使无人访问时也能继续处理队列。Pages Functions 的正常上传、浏览及删除使用按请求触发的后台任务。

照片上限为 8 MiB。D1 每块原始照片数据为 256 KiB，完整写入后通过事务切换可读取的版本。Cloudflare 公布的 D1 免费计划单库上限为 500 MB，照片实际可用空间还需扣除表、索引及其他数据。[D1 限制](https://developers.cloudflare.com/d1/platform/limits/)

## 重新构建与验证

在此目录使用 Node.js 24 或更高版本运行下列命令。构建不需要外部 npm 包。

```sh
node build.mjs
node --test test/*.test.mjs
```

默认构建读取此仓库版本控制中的 `source/`。五个运行模块与仓库设置页面都可以在这里维护。需要试用另一个工作副本时，可运行 `node build.mjs /path/to/project`，仅在本次构建中读取该目录的 `src/*.mjs` 和 `public/connect.html`。再次运行 `node build.mjs` 即可从当前仓库重新生成部署文件。部署时上传 `dist/`。

## 在切换 GitHub Pages 前使用新后端

要在独立后端域名直接注册及登录，可以把现有多文件 GitHub Pages 前端与后端合并成一个部署目录。在后端源码目录执行下列命令，将两个参数改为实际的目录路径。

```sh
node build.mjs
node package-frontend.mjs /path/to/built/github-pages /path/to/new/deployment
```

上传新目录到同一个 Cloudflare Pages 项目。在其根地址打开相应的专属邀请链接，注册该后端的主人账号，然后从同一域名的 `/connect` 登录并绑定私有仓库。预览页的登录和照片请求都发往该页面自身的域名。确认后再为正式 GitHub Pages 前端配置新的后端地址。

打包器只包含照片墙 HTML、前端脚本、样式、三个字体、字体许可和后端两个部署文件。每个公开文件都有内容校验。使用原先的双文件 `dist/` 部署时，根地址继续跳转至 `PAGES_URL`。
