import { must } from "./sys";

// worker 在自己的 worktree 里干活，只看得到提交过的文件。让它去读一个没提交的，它要么找不到，要么读到旧的。

const names = (out: string): readonly string[] => out.split("\0").filter(Boolean);

/** 没提交的：没跟踪的（整个目录都没跟踪的只列目录，以 / 结尾；忽略的不算），和跟踪了、改过没提交的。 */
function uncommitted(repo: string): readonly string[] {
  return [
    ...names(must(["git", "-C", repo, "ls-files", "-z", "--others", "--exclude-standard", "--directory", "--no-empty-directory"])),
    ...names(must(["git", "-C", repo, "diff", "--name-only", "-z", "HEAD"])),
  ];
}

function mention(path: string): RegExp {
  const bare = path.replace(/\/$/, "");
  // 只有一层的目录名可能就是个普通的词（plan、docs），带着斜杠才算提到
  const tail = path !== bare && !bare.includes("/") ? "/" : "(?![\\w-]|\\.\\w)";
  // 前面还有路径的是别的文件；写绝对路径的，worker 直接读这个目录里的，看得到
  return new RegExp(`(?<![\\w./-])(?:\\./)?${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${tail}`);
}

/** 这几段话里提到了、又没提交的文件和目录。 */
export function unseenBy(repo: string, texts: readonly string[]): readonly string[] {
  const text = texts.join("\n");
  return uncommitted(repo).filter((path) => mention(path).test(text));
}
