# 白云 HSD 开发者部落后端

白云 HSD 开发者部落的独立后端仓库。当前版本完成了服务端与数据库地基，现有 Web 页面业务数据尚未全部接入 API。

## 当前能力

- NestJS 11 + Fastify 5 模块化单体
- REST API 前缀：`/api/v1`
- PostgreSQL 16 + Prisma 6
- Docker Compose 本地数据库
- Swagger UI 与 OpenAPI JSON
- API liveness 与数据库 readiness
- 数据库不可用时，API 仍可提供 liveness；readiness 返回脱敏 HTTP 503
- SIGINT/SIGTERM 优雅关闭与 Prisma 连接释放

尚未实现真实登录、报名、成员、考核、调剂、内容管理等业务模块和业务表。

## 环境要求

- Node.js 22+
- pnpm 10.33+
- Docker Desktop / Docker Engine + Compose

## 本地启动

```powershell
pnpm install
Copy-Item .env.example .env
pnpm run db:up
pnpm run db:generate
pnpm run db:migrate
pnpm run dev
```

默认地址：

- API：`http://localhost:3001`
- Liveness：`http://localhost:3001/api/v1/health/live`
- Readiness：`http://localhost:3001/api/v1/health/ready`
- Swagger UI：`http://localhost:3001/api/docs`
- OpenAPI JSON：`http://localhost:3001/api/docs-json`
- PostgreSQL：`127.0.0.1:5433`

本地数据库使用 `5433` 是为了避免与常见的本机 PostgreSQL `5432` 冲突。需要调整时，请同时修改 `compose.yaml` 的端口映射和 `.env` 中的 `DATABASE_URL`。

`.env.example` 中的数据库口令只适用于本地开发，部署环境必须替换。

## 测试与构建

```powershell
pnpm run test
pnpm run build
pnpm run start
pnpm run db:status
```

当前自动化测试覆盖：

- liveness
- readiness 的真实数据库查询
- 数据库不可达时的 503 与敏感信息隔离
- OpenAPI 文档
- Nest shutdown hooks

## 项目结构

```text
src/
├─ health/        健康检查
├─ prisma/        Prisma 生命周期与连接
├─ app.factory.ts 应用配置、CORS、OpenAPI、关闭钩子
├─ app.module.ts  根模块
└─ main.ts        API 启动入口
prisma/
├─ schema.prisma
└─ migrations/
test/             API 与生命周期测试
compose.yaml      PostgreSQL 本地环境
```

## 当前数据边界

初始迁移只验证 Prisma 迁移链路，不创建未经评审的业务表。后续用户、成员、志愿、考核与调剂等数据模型必须依据确认后的业务规则设计并通过迁移提交。
