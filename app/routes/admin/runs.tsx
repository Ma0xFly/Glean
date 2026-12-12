import { Link } from "react-router";

// 占位页：采集运行状态由 ticket 08 填充，外观由 ticket 04 统一。
export default function AdminRuns() {
  return (
    <section>
      <h1>运行状态</h1>
      <p>建设中。</p>
      <p>
        <Link to="/admin">返回</Link>
      </p>
    </section>
  );
}
