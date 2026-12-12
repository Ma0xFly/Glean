import { Link, useParams } from "react-router";

// 占位页：条目详情由 ticket 05 填充。
export default function Item() {
  const { id } = useParams();
  return (
    <section>
      <h1>条目详情</h1>
      <p>条目 {id} 的建设中页面。</p>
      <p>
        <Link to="/">返回首页</Link>
      </p>
    </section>
  );
}
