import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { gradingAPI } from '../services/api';
import './Dashboard.css';

const Dashboard = () => {
  const navigate = useNavigate();
  const [tests, setTests] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const data = await gradingAPI.getTests();
        setTests(Array.isArray(data) ? data : data.results || []);
      } catch (err) {
        console.error('Failed to fetch tests:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  const totalExams = tests.length;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const upcomingTests = tests.filter(t => {
    const testDate = new Date(t.test_date);
    return testDate >= today;
  });
  const upcomingExams = upcomingTests.length;

  const upcomingList = upcomingTests
    .sort((a, b) => new Date(a.test_date) - new Date(b.test_date))
    .slice(0, 10);


  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  if (loading) {
    return (
      <div className="db-page">
        <div className="db-loading">Loading dashboard...</div>
      </div>
    );
  }

  return (
    <div className="db-page">
      <h1 className="db-title">Central Academic Team Dashboard</h1>

      {/* Summary Cards */}
      <div className="db-cards">
        <div className="db-card">
          <div className="db-card-icon db-icon-total">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
            </svg>
          </div>
          <div className="db-card-info">
            <span className="db-card-label">Total Exams</span>
            <span className="db-card-value">{totalExams}</span>
          </div>
        </div>

        <div className="db-card">
          <div className="db-card-icon db-icon-upcoming">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
            </svg>
          </div>
          <div className="db-card-info">
            <span className="db-card-label">Upcoming Exams</span>
            <span className="db-card-value">{upcomingExams}</span>
          </div>
        </div>

      </div>

      {/* Two-column tables */}
      <div className="db-tables">
        {/* All Exams */}
        <div className="db-table-card">
          <div className="db-table-header">
            <h2 className="db-table-title">All Exams</h2>
            <button className="db-view-all" onClick={() => navigate('/exam-management')}>
              View All
            </button>
          </div>
          <table className="db-table">
            <thead>
              <tr>
                <th>Exam Name</th>
                <th>Grade</th>
                <th>Subject</th>
                <th>Date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {tests.length === 0 ? (
                <tr>
                  <td colSpan="5" className="db-empty">No exams created</td>
                </tr>
              ) : (
                tests.slice(0, 10).map(test => (
                  <tr key={test.test_id} onClick={() => navigate('/exam-management')}>
                    <td className="db-cell-name">{test.test_name}</td>
                    <td>{test.grade}</td>
                    <td>{test.subject || ''}</td>
                    <td>{formatDate(test.test_date)}</td>
                    <td>
                      <span className={`db-status db-status-${(test.status || 'scheduled').toLowerCase()}`}>
                        {(test.status || 'SCHEDULED').toUpperCase()}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Upcoming Exams */}
        <div className="db-table-card">
          <div className="db-table-header">
            <h2 className="db-table-title">Upcoming Exams</h2>
            <button className="db-view-all" onClick={() => navigate('/exam-management')}>
              View All
            </button>
          </div>
          <table className="db-table">
            <thead>
              <tr>
                <th>Exam Name</th>
                <th>Grade</th>
                <th>Subject</th>
                <th>Date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {upcomingList.length === 0 ? (
                <tr>
                  <td colSpan="5" className="db-empty">No upcoming exams</td>
                </tr>
              ) : (
                upcomingList.map(test => (
                  <tr key={test.test_id} onClick={() => navigate('/exam-management')}>
                    <td className="db-cell-name">{test.test_name}</td>
                    <td>{test.grade}</td>
                    <td>{test.subject || ''}</td>
                    <td>{formatDate(test.test_date)}</td>
                    <td>
                      <span className="db-status db-status-scheduled">SCHEDULED</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
