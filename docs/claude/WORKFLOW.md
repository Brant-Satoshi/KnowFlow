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

## Worktree 与代码审查

### 开工

主目录平时留在 `main`，用于同步和集成。新功能、跨模块修复、重构和实验各用一个任务分支和一个 worktree。错字、样式微调等小改动可以在干净的工作区开短分支完成，再切回 `main`。

开工先跑 `wt list`。已有 worktree 就用 `wt switch <分支或路径>` 打开。新任务从最新的 `origin/main` 创建。主目录已经在 `main` 且工作区干净时，用 `git pull --ff-only origin main` 更新本地 `main`。

```sh
git fetch origin
wt switch --create codex/my-task --base origin/main
```

按下面的本机配置，这个命令会创建 `../knowflow.worktrees/codex-my-task/`。Shell 集成会切换当前终端的目录，也可以用 `wt list` 找到路径后手动 `cd`。已有 worktree 沿用实际路径。

#### Worktrunk 本机配置

在 `~/.config/worktrunk/config.toml` 中，为 KnowFlow 设置路径、清理默认值和 `wt review`。

```toml
[projects."github.com/Brant-Satoshi/KnowFlow"]
worktree-path = "{{ repo_path }}.worktrees/{{ branch | sanitize }}"
list.columns = ["branch", "status", "path"]
remove.delete-branch = false

aliases.review = '''
set -e
printf '\nWorktree\n'
git rev-parse --show-toplevel
git --no-optional-locks -c core.quotePath=false status --short --branch --untracked-files=all

printf '\nCommits and diff against the merge base with origin/main\n'
git --no-pager log --oneline origin/main..HEAD
git --no-pager diff --stat origin/main...HEAD

printf '\nUncommitted tracked diff against HEAD\n'
git --no-pager diff --stat HEAD
'''
```

### 初始化与并行开发

进入任务目录后安装依赖。需要运行应用时，按 README 准备该 worktree 自己的 `.env.local`，已有文件就沿用。并行跑服务时每个 worktree 选一个空闲端口。数据库由 `DATABASE_URL` 决定，跑会写数据的 E2E、seed、迁移或重嵌入前先确认目标库允许该操作。详见 [必填环境变量](../../README.zh-CN.md#必填环境变量)。

```sh
pnpm install --frozen-lockfile
pnpm dev --port 3001
```

初始化步骤稳定后，可以用 Worktrunk hooks 自动安装依赖和管理本地开发服务。数据库操作仍使用任务选定的目标库。

我在各任务目录里分别启动 Claude Code 或 Codex。每个会话拿到对应的 Issue 或任务描述、验收条件和相关 ADR。编辑器和 Agent 使用同一个目录。独立任务可以并行，涉及同一接口或迁移的任务先定接口和合并顺序，再分头实现。

在开工、依赖合并或准备 PR 时同步主线。在 Agent 暂停、改动已妥善保存且工作区干净时，从任务目录执行 `git fetch origin` 和 `git rebase origin/main`。已发布的分支先和协作者约定同步方式。涉及检索或回答质量的任务，在改代码前按 `rag-eval-loop` 保存基线。

### 审查与验证

先用 `wt list` 找到目标分支和路径。进入该 worktree 审查，也可以在主目录用 `wt -C <路径> review` 看摘要。旧目录和 detached HEAD 都可以用路径定位。

在目标 worktree 里，依次打开已经提交的补丁、暂存和未暂存的补丁，再检查未跟踪文件。PR 目标是其他分支时，把 `origin/main` 换成实际的目标分支。

```sh
git log --oneline origin/main..HEAD
git diff origin/main...HEAD
git diff --cached
git diff
git ls-files --others --exclude-standard
```

打开未跟踪文件，核对需求、ADR、改动范围、边界情况和测试。同步目标分支后按 [审查与门禁](#审查与门禁) 跑受影响的检查，在交接时列出 **分支、worktree 路径、比较基线、检查结果和剩余本地改动**。

### 提交与合并

只暂存这次任务的文件，把改动组成可独立审查的提交。通过本地检查后推送任务分支并创建 Draft PR，附上变更说明和验证结果。Agent 获得授权后才提交、推送或开 PR。

```sh
git push -u origin HEAD
gh pr create --base main --draft --fill
```

PR 准备好后用 `gh pr ready` 转为待审查。我完成人工审查并确认 CI 通过后，逐个用 `gh pr merge <编号> --squash` 合并。有依赖的任务等前置 PR 合并，再同步 `origin/main` 并复跑受影响的检查。

### 收尾

从主目录确认对应 PR 已合并。回收旧 worktree 时，逐个确认可以从现有分支找回需要保留的提交。结束该目录的 Agent 会话和开发服务，检查本地改动、未跟踪文件和忽略的本地文件（如 `.env.local`），先转存需要保留的内容。把示例路径换成 `wt list` 中的实际路径。

```sh
worktree="../knowflow.worktrees/codex-my-task"
git -C "$worktree" status --short --untracked-files=all
git -C "$worktree" status --short --ignored=matching
```

确认目录可回收后，执行 `wt remove --no-delete-branch "$worktree"`。如果主目录仍停在任务分支，等本地改动处理完毕后切回 `main`，再执行 `git pull --ff-only origin main`。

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

- 按 [提交与合并](#提交与合并) 操作，由我在人工审查和 CI 通过后合并。
- 大任务结束后跑 `/retro`：把这次踩的坑变成自动检查、skill 或 CLAUDE.md 里的规则。能写成确定性检查的，优先写成检查。

## Skill 清单

**项目 skill**（`.claude/skills/`；`.agents/skills` 是指向它的符号链接）：`ship-check`、`rag-eval-loop`、`add-db-table`、`write-adr`、`sync-docs`。

**mattpocock-skills**
- 只能我自己输入：`/grill-me`、`/grill-with-docs`、`/improve-codebase-architecture`、`/to-spec`、`/to-tickets`、`/implement`、`/retro`
- AI 可以调用：`diagnosing-bugs`、`tdd`、`code-review`

## 注意

- **第一次使用前**先自己运行一次 `/setup-matt-pocock-skills`，把 issue tracker 配成 GitHub Issues。
- **`/code-review` 重名**：直接输入 `/code-review` 调到的是内置的找 bug 版本。按 spec 审查要用 `mattpocock-skills:code-review`。
