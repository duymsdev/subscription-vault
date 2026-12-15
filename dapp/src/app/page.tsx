import Link from "next/link";

export default function Home() {
  return (
    <div className="page">
      <section className="hero">
        <h1>Web3 Subscription Vault</h1>
        <p>
          Thu phí thuê bao định kỳ kiểu <i>pull-payment</i> trên Cardano: nạp trước ngân sách vào Vault, Nhà cung cấp chỉ rút
          đúng 1 kỳ khi đến hạn. Thẻ hội viên CIP-68 tự lên hạng Bronze → Silver → Gold để được giảm 10% / 20%.
        </p>
        <div className="row">
          <Link className="btn" href="/subscriber">Tôi là khách hàng</Link>
          <Link className="btn ghost" href="/provider">Tôi là nhà cung cấp</Link>
        </div>
      </section>
      <table className="tiers">
        <thead><tr><th>Hạng</th><th>Kỳ</th><th>Giảm</th><th>Phí / kỳ</th></tr></thead>
        <tbody>
          <tr><td>Bronze</td><td>1 → 2</td><td>0%</td><td>10 ADA</td></tr>
          <tr><td>Silver</td><td>3 → 5</td><td>10%</td><td>9 ADA</td></tr>
          <tr><td>Gold</td><td>6+</td><td>20%</td><td>8 ADA</td></tr>
        </tbody>
      </table>
    </div>
  );
}
