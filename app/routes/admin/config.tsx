import { Link } from "react-router";

// 占位页：主题、标签、关键词和互动量上下限的配置由 ticket 02 填充。
export default function AdminConfig() {
  return (
    <section>
      <h1>主题、标签与关键词</h1>
      <p>建设中。</p>
      <p>
        <Link to="/admin">返回</Link>
      </p>
    </section>
  );
}
