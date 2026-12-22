import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import Overview from "./pages/Overview";
import Screener from "./pages/Screener";
import Stock from "./pages/Stock";
import Backtest from "./pages/Backtest";
import Data from "./pages/Data";
import Forward from "./pages/Forward";
import Methods from "./pages/Methods";
import Study from "./pages/Study";

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Study />} />
        <Route path="/market" element={<Overview />} />
        <Route path="/forward" element={<Forward />} />
        <Route path="/data" element={<Data />} />
        <Route path="/signals" element={<Screener />} />
        <Route path="/stock/:ticker" element={<Stock />} />
        <Route path="/backtest" element={<Backtest />} />
        <Route path="/methods" element={<Methods />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
