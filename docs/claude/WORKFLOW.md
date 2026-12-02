# 工作流

按任务类型进入。中间有两道人工关卡：**目标和方案由我（用户）拍板，合并前我必须讲清楚改动**。AI 负责追问、拆分任务、写测试和实现、跑检查。

```
 小改动          Feature            Bug Fix            Refactoring
（typo/配置）   新功能              缺陷修复            架构重构
    │       /grill-with-docs    diagnosing-bugs   /improve-codebase-architecture
    │        澄清需求             复现与定位          找可加深的模块
    │             └──────────────────┼──────────────────┘
    │                                ▼
    │                   ① Human Decision Gate
    │                   我确认目标、约束和技术方案
    │                                ▼
    │                    /to-spec →（/to-tickets）
    │                    写 spec；复杂任务再拆 ticket
    │                                ▼
    │                       /implement + tdd
    │                         Red → Green
    │                                ▼
    │              code-review + ship-check（+ rag-eval-loop）
    │                代码审查、本地门禁、质量评估
    │                                ▼
    │                      ② Human Review
    │                    三句话讲清这个 diff
    └───────────────────────────────▼
                           CI → Merge
                                ▼
                     /retro（大任务之后）
```

## 入口

| 类型 | 入口 | 产出 |
|---|---|---|
| **小改动** | 不走流程：直接改 → 跑最相关的检查 → CI | 一个小 commit。判断标准：一眼能看懂，不涉及任何设计选择。拿不准的就不算小改动 |
| **Feature** | `/grill-with-docs`（小功能用 `/grill-me`） | 需求和难以回退的决定都问清楚了；边问边写 ADR 和 GLOSSARY |
| **Bug Fix** | `diagnosing-bugs` | 一条已经跑过、能稳定复现红灯的命令，加上根因假设 |
| **Refactoring** | `/improve-codebase-architecture` | 挑出一个可以加深的模块，接着进入 grill |

## ① Human Decision Gate

在写 spec 之前，**我先说**以下几件事，AI 再补充或反驳：

- 目标：做完以后什么变成了真的
- 约束：不能动什么（schema、响应结构、路由、依赖）
- 方案：选哪个，为什么不选另一个
- Bug：根因是什么（只说"在哪里坏"不够）

讲不出来，就说明回到上一步还没问完。

## 中间步骤

- **`/to-spec`**：spec 发到 GitHub Issue。我逐条审 Implementation Decisions，讲不出理由的就退回 ①。
- **`/to-tickets`**：只在复杂任务时用，也就是需要拆成几个有先后依赖的切片时。
- **`/implement`**：按 spec 或 ticket 实现，在**我确认过的 seam** 上走 `tdd`。跑完它会自己调用 `code-review` 并提交。不要用 `/implement-spec`：它会让多个子 agent 并行全自动开发，绕过了我做决定的环节。
- **Red → Green**：重构不放在 tdd 循环里，放到 code-review。

## 审查与门禁

| 检查 | 什么时候 | 看什么 |
|---|---|---|
| `mattpocock-skills:code-review` | 每次 | Standards 轴（规范、代码坏味道）+ Spec 轴（漏做、多做、做错） |
| `ship-check` | 每次 | 本地门禁：build / lint / 单测 / pytest / e2e / 迁移重跑，以及 API、租户隔离、UI、流式的检查 |
| `rag-eval-loop` | 只有检索或回答质量相关的改动 | 相同条件下前后对比。**我先预测指标会怎么变**，再看结果 |

CI 绿了不等于检查过了：租户隔离和 Python 集成还没进 CI（`TECH_DEBT.md` TEST-01），所以 `ship-check` 不能省。

## ② Human Review

合并前，我用三句话讲清楚：

1. 这个 diff 改了什么
2. 为什么这么改
3. 哪里最可能出问题

讲不出来就不合并。回去读 diff，或者让 AI 追问我，直到能讲清为止。

## CI → Merge → Retro

- CI 通过后由我来合并。
- 大任务结束后跑 `/retro`：把这次踩的坑变成自动检查、skill 或 CLAUDE.md 里的规则。能写成确定性检查的，优先写成检查。

## Skill 清单

**项目 skill**（`.claude/skills/`；`.agents/skills` 是指向它的符号链接）：`ship-check`、`rag-eval-loop`、`add-db-table`、`write-adr`、`sync-docs`。

**mattpocock-skills**
- 只能我自己输入：`/grill-me`、`/grill-with-docs`、`/improve-codebase-architecture`、`/to-spec`、`/to-tickets`、`/implement`、`/retro`
- AI 可以调用：`diagnosing-bugs`、`tdd`、`code-review`

## 注意

- **第一次使用前**先自己运行一次 `/setup-matt-pocock-skills`，把 issue tracker 配成 GitHub Issues。
- **`/code-review` 重名**：直接输入 `/code-review` 调到的是内置的找 bug 版本。按 spec 审查要用 `mattpocock-skills:code-review`。
