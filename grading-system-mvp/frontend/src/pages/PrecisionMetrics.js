import React, { useState, useEffect } from 'react';
import { gradingAPI } from '../services/api';
import { HiChartBar, HiRefresh } from 'react-icons/hi';
import './PrecisionMetrics.css';

function PrecisionMetrics() {
  const [metrics, setMetrics] = useState(null);
  const [tests, setTests] = useState([]);
  const [selectedTest, setSelectedTest] = useState('');
  const [loading, setLoading] = useState(true);

  const loadMetrics = async (testId) => {
    setLoading(true);
    try {
      const data = await gradingAPI.getPrecisionMetrics(testId || undefined);
      setMetrics(data);
    } catch (e) {
      console.error('Failed to load precision metrics:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const loadTests = async () => {
      try {
        const data = await gradingAPI.getTests();
        setTests(data.results || data || []);
      } catch (e) {
        console.error('Failed to load tests:', e);
      }
    };
    loadTests();
    loadMetrics('');
  }, []);

  const handleTestChange = (e) => {
    const testId = e.target.value;
    setSelectedTest(testId);
    loadMetrics(testId);
  };

  const getPrecisionColor = (pct) => {
    if (pct >= 80) return '#059669';
    if (pct >= 60) return '#d97706';
    return '#dc2626';
  };

  const getBarWidth = (value, max) => {
    if (max === 0) return 0;
    return Math.min(100, (value / max) * 100);
  };

  if (loading && !metrics) {
    return <div className="pm-page"><div className="pm-loading">Loading metrics...</div></div>;
  }

  const overall = metrics?.overall || { total: 0, correct: 0, wrong: 0, precision: 0 };

  return (
    <div className="pm-page">
      <div className="pm-header">
        <div className="pm-header-left">
          <HiChartBar className="pm-header-icon" />
          <div>
            <h1 className="pm-title">Precision Metrics</h1>
            <p className="pm-subtitle">Extraction accuracy analysis</p>
          </div>
        </div>
        <div className="pm-header-right">
          <select className="pm-filter-select" value={selectedTest} onChange={handleTestChange}>
            <option value="">All Tests</option>
            {tests.map(t => (
              <option key={t.test_id} value={t.test_id}>{t.test_name} ({t.grade})</option>
            ))}
          </select>
          <button className="pm-refresh-btn" onClick={() => loadMetrics(selectedTest)}>
            <HiRefresh /> Refresh
          </button>
        </div>
      </div>

      {/* Overall Summary Cards */}
      <div className="pm-summary-row">
        <div className="pm-summary-card pm-card-total">
          <div className="pm-card-value">{overall.total}</div>
          <div className="pm-card-label">Total Extractions</div>
        </div>
        <div className="pm-summary-card pm-card-correct">
          <div className="pm-card-value">{overall.correct}</div>
          <div className="pm-card-label">Correct</div>
        </div>
        <div className="pm-summary-card pm-card-wrong">
          <div className="pm-card-value">{overall.wrong}</div>
          <div className="pm-card-label">Wrong (Flagged)</div>
        </div>
        <div className="pm-summary-card pm-card-precision">
          <div className="pm-card-value" style={{ color: getPrecisionColor(overall.precision) }}>
            {overall.precision}%
          </div>
          <div className="pm-card-label">Overall Precision</div>
        </div>
      </div>

      {loading && <div className="pm-loading-overlay">Updating...</div>}

      <div className="pm-grid">
        {/* Per-Grade Precision */}
        <div className="pm-section">
          <h3 className="pm-section-title">Precision by Grade</h3>
          <table className="pm-table">
            <thead>
              <tr>
                <th>Grade</th>
                <th>Total</th>
                <th>Correct</th>
                <th>Wrong</th>
                <th>Precision</th>
              </tr>
            </thead>
            <tbody>
              {(metrics?.by_grade || []).map(g => (
                <tr key={g.grade}>
                  <td className="pm-td-bold">{g.grade}</td>
                  <td>{g.total}</td>
                  <td className="pm-td-correct">{g.correct}</td>
                  <td className="pm-td-wrong">{g.wrong}</td>
                  <td>
                    <div className="pm-precision-bar-wrap">
                      <div
                        className="pm-precision-bar"
                        style={{ width: `${g.precision}%`, background: getPrecisionColor(g.precision) }}
                      />
                      <span className="pm-precision-val" style={{ color: getPrecisionColor(g.precision) }}>
                        {g.precision}%
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Per-Question Fail Rate */}
        <div className="pm-section">
          <h3 className="pm-section-title">Fail Rate by Question</h3>
          <div className="pm-bars">
            {(metrics?.by_question || []).map(q => (
              <div key={q.question} className="pm-bar-row">
                <span className="pm-bar-label">{q.question}</span>
                <div className="pm-bar-track">
                  <div
                    className="pm-bar-fill pm-bar-fail"
                    style={{ width: `${q.fail_rate}%` }}
                  />
                </div>
                <span className="pm-bar-value">{q.fail_rate}%</span>
              </div>
            ))}
          </div>
        </div>

        {/* Per-Method Precision */}
        <div className="pm-section">
          <h3 className="pm-section-title">Precision by Extraction Method</h3>
          <table className="pm-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Total</th>
                <th>Correct</th>
                <th>Fail Rate</th>
              </tr>
            </thead>
            <tbody>
              {(metrics?.by_method || []).map(m => (
                <tr key={m.method}>
                  <td className="pm-td-bold pm-method-tag">{m.method}</td>
                  <td>{m.total}</td>
                  <td className="pm-td-correct">{m.correct}</td>
                  <td>
                    <span
                      className="pm-fail-badge"
                      style={{ background: getPrecisionColor(100 - m.fail_rate) + '20', color: getPrecisionColor(100 - m.fail_rate) }}
                    >
                      {m.fail_rate}%
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Flag Reasons */}
        <div className="pm-section">
          <h3 className="pm-section-title">Flag Reasons Distribution</h3>
          <div className="pm-bars">
            {(metrics?.by_flag_reason || []).map(r => (
              <div key={r.reason} className="pm-bar-row">
                <span className="pm-bar-label pm-bar-label-wide">{r.reason}</span>
                <div className="pm-bar-track">
                  <div
                    className="pm-bar-fill pm-bar-flag"
                    style={{ width: `${r.percentage}%` }}
                  />
                </div>
                <span className="pm-bar-value">{r.count} ({r.percentage}%)</span>
              </div>
            ))}
            {(metrics?.by_flag_reason || []).length === 0 && (
              <p className="pm-empty">No flagged extractions</p>
            )}
          </div>
        </div>

        {/* Manual Correction Load */}
        <div className="pm-section pm-section-full">
          <h3 className="pm-section-title">Manual Correction Load</h3>
          <table className="pm-table">
            <thead>
              <tr>
                <th>Grade</th>
                <th>Total Students</th>
                <th>Need Manual Correction</th>
                <th>Fully Auto</th>
                <th>Manual %</th>
              </tr>
            </thead>
            <tbody>
              {(metrics?.manual_correction || []).map(m => (
                <tr key={m.grade}>
                  <td className="pm-td-bold">{m.grade}</td>
                  <td>{m.total_students}</td>
                  <td className="pm-td-wrong">{m.need_correction}</td>
                  <td className="pm-td-correct">{m.fully_auto}</td>
                  <td>
                    <span
                      className="pm-fail-badge"
                      style={{ background: m.manual_pct > 50 ? '#fef2f2' : '#f0fdf4', color: m.manual_pct > 50 ? '#dc2626' : '#059669' }}
                    >
                      {m.manual_pct}%
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default PrecisionMetrics;
