# 09 · GitHub 上传与网络诊断

## 一、上传源码到 GitHub

源码 ZIP 解压后即为仓库根目录，包含 `.gitignore`、`.github/`、`docs/` 等隐藏与目录结构。GitHub 网页端**不支持直接上传整个文件夹**，推荐使用 Git 命令行。

### 方式 A：命令行推送（推荐）

```bash
cd library-seat-reservation
git init
git add .
git commit -m "feat: initial release - library seat reservation mini program"
git remote add origin https://github.com/<你的用户名>/library-seat-reservation.git
git branch -M main
git push -u origin main
```

首次推送需要 **Personal Access Token**：GitHub → Settings → Developer settings → Personal access tokens → Generate new token（勾选 `repo`），推送时用户名填 GitHub 账号、密码填 Token。也可安装 Git Credential Manager 自动保存。

仓库辅助脚本：

```bash
# Git Bash / macOS / Linux
bash scripts/push-to-github.sh https://github.com/<用户名>/<仓库名>.git
```
```powershell
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File scripts\push-to-github.ps1 -RepoUrl "https://github.com/<用户名>/<仓库名>.git"
```

### 方式 B：GitHub 网页端

1. 新建空仓库（**不要**勾选初始化 README / LICENSE，避免冲突）。
2. 进入仓库 → `Add file` → `Upload files`，把解压后的文件分批拖入（注意隐藏文件 `.gitignore`、`.github/` 需要在本地显示隐藏文件后选择）。文件较多，不如方式 A 高效。

### 推送前检查

- [ ] `project.config.json` 中的 AppID 已替换（或确认不介意公开 `touristappid` 占位符）
- [ ] 源码中不含 Token、AppSecret、openid 等敏感信息（本项目使用 `DYNAMIC_CURRENT_ENV`，不含任何密钥）
- [ ] `node scripts/validate.js` 通过
- [ ] `README.md` 中的 `YOUR_USERNAME` 占位符已替换为你的 GitHub 用户名（影响 CI 徽章与文档链接）
- [ ] 已阅读并同意 [LICENSE](../LICENSE)（MIT）

## 二、本机网络诊断报告

使用 **GitHub 加速器** skill 的 `check` 只读诊断，实测时间 2026-12-06 11:16（Windows / Git Bash，未修改任何系统配置）：

```
[1/4] 域名直连状态
  ✓ github.com                    直连正常
  ✓ api.github.com                直连正常
  ✓ codeload.github.com           直连正常
  ✗ gist.github.com               直连失败
  ✗ raw.githubusercontent.com     直连失败
  ✓ gist.githubusercontent.com    直连正常
  ✓ objects.githubusercontent.com 直连正常
  ✓ avatars.githubusercontent.com 直连正常
  ✓ camo.githubusercontent.com    直连正常
  ✓ user-images.githubusercontent.com 直连正常
  ✓ cloud.githubusercontent.com   直连正常
  ✓ desktop.githubusercontent.com 直连正常

[1.5/4] Agent 沙箱环境（检测到注入代理 http://127.0.0.1:3327）
  · 沙箱代理路径 github.com 可通 → 命令行 git/curl 可保留默认环境

[2/4] SSH 通道
  ✗ 22 端口不通
  ✗ ssh.github.com:443 不通

[3/4] 为失败域名寻找可用 IP
  ✗ gist.github.com / raw.githubusercontent.com：所有候选 IP 均不通

[4/4] 镜像通道
  ✓ 可用镜像 https://gh-proxy.com
  - git insteadOf: 未配置；SSH-over-443 兜底：未配置
```

### 结论与对策

| 结论 | 对策 |
| --- | --- |
| `github.com` 与 `api.github.com` 直连正常 | 创建仓库、HTTPS 推送均可正常进行 |
| **SSH 通道全不通** | 必须使用 **HTTPS + Personal Access Token**，不要用 `git@github.com:...` 或配置 SSH-over-443 |
| `raw.githubusercontent.com`、`gist.github.com` 直连失败且候选 IP 全灭 | hosts 方式无法修复；不影响推送。需要拉取 raw 资源时用镜像前缀：`https://gh-proxy.com/https://raw.githubusercontent.com/...` |
| 沙箱代理路径可通 | 命令行保持默认代理环境即可，无需绕代理 |
| 可选镜像 `https://gh-proxy.com` | 仅当 `github.com` 也抖动时使用：`git clone https://gh-proxy.com/https://github.com/<用户>/<仓库>.git` |

### 是否需要执行 apply？

诊断显示失败域名的所有候选 IP 在本机网络下均不可达，写入 hosts 对这两个域名**无效**；而推送所需的主站域名已经直连正常。因此**本次无需执行 `apply`**（改系统 hosts 属于系统级修改，需用户授权）。若日后 `github.com` 也开始抖动，再运行一次 GitHub 加速器的 `check` → 征得同意 → `apply` 刷新 IP 池即可，该操作幂等且可回滚。

> 说明：本诊断仅为只读实测结果，未修改本机 hosts、git 全局配置或 SSH 配置。
