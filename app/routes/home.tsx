import type { MetaFunction } from "react-router";
import { Link } from "react-router";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { buttonClass } from "../components/ui/Controls";
import { Kicker } from "../components/ui/Kicker";
import { Wordmark } from "../components/Wordmark";

export const meta: MetaFunction = () => [
  { title: "Glean" },
  { name: "description", content: "个人情报站" },
];

// 首页外壳：站点名、进后台的入口，以及留给「新料」的区域。
// 「新料」列表本身由 ticket 05 填入，这里先占住位置和样式。
export default function Home() {
  return (
    <div className="min-h-dvh bg-bg">
      <header className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link to="/" aria-label="Glean 首页">
          <Wordmark />
        </Link>
        <div className="flex items-center gap-2">
          <ThemeSwitch />
          <Link to="/admin/config" className={buttonClass("primary")}>
            进入后台
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1080px] px-4 pb-20 sm:px-6">
        <section className="border-b border-line pb-8 pt-10 sm:pt-14">
          <Kicker>个人情报站</Kicker>
          <h1 className="mt-4 max-w-[620px] text-[30px] font-semibold leading-tight tracking-tight text-ink sm:text-[38px]">
            从信源里捞出你还没刷到的好东西。
          </h1>
          <p className="mt-3 max-w-[560px] text-[14px] leading-relaxed text-ink-3">
            Glean 从 B站、X 和公众号里取回条目，按你关心的话题筛选、评分，把值得看的放在这里。
          </p>
        </section>

        <section className="pt-8" aria-labelledby="fresh-title">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 id="fresh-title" className="text-[19px] font-semibold tracking-tight text-ink">
                新料
              </h2>
              <p className="mt-1 text-[13px] text-ink-3">按发布时间排列，采集脚本推送后出现在这里。</p>
            </div>
            <span className="chip">暂无条目</span>
          </div>
          <div className="card mt-4 flex flex-col items-center px-6 py-16 text-center">
            <p className="text-[15px] font-semibold text-ink-2">还没有新料</p>
            <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-4">
              这个区域留给之后的信息流。接上采集脚本后，新条目会按时间排在这里。
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
