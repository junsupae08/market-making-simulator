import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import Overview from "./pages/Overview";
import Screener from "./pages/Screener";
import Stock from "./pages/Stock";
import Backtest from "./pages/Backtest";
import Methodology from "./pages/Methodology";

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/screener" element={<Screener />} />
        <Route path="/stock/:ticker" element={<Stock />} />
        <Route path="/backtest" element={<Backtest />} />
        <Route path="/methodology" element={<Methodology />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
