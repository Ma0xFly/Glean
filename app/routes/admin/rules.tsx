import { Link } from "react-router";

// 占位页：屏蔽规则与例外规则由 ticket 06 填充，外观由 ticket 04 统一。
export default function AdminRules() {
  return (
    <section>
      <h1>屏蔽规则</h1>
      <p>建设中。</p>
      <p>
        <Link to="/admin">返回</Link>
      </p>
    </section>
  );
}
