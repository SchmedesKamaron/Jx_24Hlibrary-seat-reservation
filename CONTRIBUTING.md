# 贡献指南

感谢你愿意改进本项目。请先阅读 [README.md](README.md) 了解项目背景与范围，以及 [docs/06-业务规则.md](docs/06-业务规则.md) 了解状态机设计。

## 提交 Issue

- **Bug**：使用 `.github/ISSUE_TEMPLATE/bug_report.md` 模板，注明基础库版本、云函数名称、错误码 `code` 与复现步骤。请勿粘贴 openid、Token、AppSecret 等敏感信息。
- **功能建议**：使用 `feature_request.md` 模板，说明该功能如何服务于函件提出的三条建议，以及是否影响「现场号牌取座」这一普惠通道。

## 提交 Pull Request

1. Fork 仓库并基于 `main` 创建分支，命名建议 `feat/xxx` 或 `fix/xxx`。
2. 保持微信原生写法：不使用浏览器 API（`window` / `document` / `localStorage` / `fetch`），WXML 中不写函数调用、`?.`、`??` 与箭头函数，复杂计算放入页面 JS 的 `data`。
3. 新增页面时同步更新 `app.json.pages`，并补齐 `.js` / `.json` / `.wxml` / `.wxss` 四件套。
4. 新增云函数时补齐 `index.js` + `package.json`，统一使用 `{ ok, data }` / `{ ok:false, code, message }` 响应格式，并在 [docs/04-云函数API.md](docs/04-云函数API.md) 登记。
5. 管理端云函数必须调用 `requireAdmin(openid)`；涉及读者数据的读写必须带 `openid` 约束。
6. 本地执行 `node scripts/validate.js`，确保全部检查通过后再提交。
7. PR 描述中说明改动动机、影响范围与验证方式。

## 代码风格

- 缩进 2 空格，字符串使用单引号，语句末尾加分号（JS）。
- 状态常量统一取自 `miniprogram/utils/constants.js`，云函数侧保持一致，避免魔法字符串。
- 中文文案面向读者，错误提示应给出可操作建议，不要只写「失败」。

## 范围边界

本项目是依据读者建议函设计的开源技术原型，不代任何馆方作出承诺。涉及真实场馆对接、用户隐私数据处理、等保合规的改动，请在 Issue 中先讨论。
