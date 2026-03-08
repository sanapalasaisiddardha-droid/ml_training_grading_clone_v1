import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { gradingAPI } from '../services/api';
import {
  HiChartBar, HiUsers, HiAcademicCap, HiClock,
  HiDocumentText, HiDownload, HiEye, HiChevronLeft, HiChevronRight,
  HiX
} from 'react-icons/hi';
import './ResultsManagement.css';

const ResultsManagement = () => {
  const navigate = useNavigate();
  const [tests, setTests] = useState([]);
  const [allResults, setAllResults] = useState([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'upcoming' | 'completed'
  const [gradeFilter, setGradeFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const perPage = 6;

  useEffect(() => {
    fetchAllResults();
  }, []);

  const fetchAllResults = async () => {
    try {
      setLoading(true);
      const testsData = await gradingAPI.getTests();
      const testsList = Array.isArray(testsData) ? testsData : testsData.results || [];
      setTests(testsList);

      const resultsPromises = testsList.map(async (test) => {
        try {
          const data = await gradingAPI.getTestResults(test.test_id);
          if (data && data.results && data.results.length > 0) {
            return { test, results: data };
          }
          return null;
        } catch {
          return null;
        }
      });

      const allData = await Promise.all(resultsPromises);
      setAllResults(allData.filter(Boolean));
    } catch (err) {
      console.error('Failed to fetch results:', err);
    } finally {
      setLoading(false);
    }
  };

  // Unique filter values
  const uniqueGrades = [...new Set(tests.map(t => t.grade).filter(Boolean))].sort();
  const uniqueSubjects = [...new Set(tests.map(t => t.subject).filter(Boolean))].sort();

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Filter
  const filteredResults = allResults.filter(({ test }) => {
    const testDate = new Date(test.test_date);
    const isUpcoming = testDate >= today;

    if (statusFilter === 'upcoming' && !isUpcoming) return false;
    if (statusFilter === 'completed' && isUpcoming) return false;
    if (gradeFilter && test.grade !== gradeFilter) return false;
    if (subjectFilter && test.subject !== subjectFilter) return false;
    if (dateFrom && test.test_date < dateFrom) return false;
    if (dateTo && test.test_date > dateTo) return false;
    return true;
  });

  // Pagination
  const totalPages = Math.ceil(filteredResults.length / perPage);
  const paginatedResults = filteredResults.slice((currentPage - 1) * perPage, currentPage * perPage);

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilter, gradeFilter, subjectFilter, dateFrom, dateTo]);

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ', ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  };

  const clearFilters = () => {
    setStatusFilter('all');
    setGradeFilter('');
    setSubjectFilter('');
    setDateFrom('');
    setDateTo('');
  };

  const hasActiveFilters = gradeFilter || subjectFilter || dateFrom || dateTo || statusFilter !== 'all';

  if (loading) {
    return (
      <div className="rm-page">
        <div className="rm-loading">
          <div className="rm-spinner" />
          <p>Loading results...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="rm-page">
      {/* Page Title */}
      <h1 className="rm-title">Test</h1>

      {/* Filters Row */}
      <div className="rm-filter-bar">
        <div className="rm-filter-item">
          <label className="rm-filter-label">Status</label>
          <div className="rm-status-toggle">
            <button
              className={`rm-status-btn ${statusFilter === 'upcoming' ? 'active' : ''}`}
              onClick={() => setStatusFilter(statusFilter === 'upcoming' ? 'all' : 'upcoming')}
            >
              Upcoming
            </button>
            <button
              className={`rm-status-btn ${statusFilter === 'completed' ? 'active completed' : ''}`}
              onClick={() => setStatusFilter(statusFilter === 'completed' ? 'all' : 'completed')}
            >
              Completed
            </button>
          </div>
        </div>

        <div className="rm-filter-item">
          <label className="rm-filter-label">Grade</label>
          <select
            className="rm-select"
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
          >
            <option value="">All Grades</option>
            {uniqueGrades.map(g => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
        </div>

        <div className="rm-filter-item">
          <label className="rm-filter-label">Subject</label>
          <select
            className="rm-select"
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
          >
            <option value="">All Subjects</option>
            {uniqueSubjects.map(s => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>

        <div className="rm-filter-item">
          <label className="rm-filter-label">Date Range</label>
          <div className="rm-date-range">
            <input
              type="date"
              className="rm-date-input"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
            <span className="rm-date-sep">→</span>
            <input
              type="date"
              className="rm-date-input"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </div>
        </div>
      </div>

      {hasActiveFilters && (
        <button className="rm-clear-filters" onClick={clearFilters}>
          <HiX /> Clear all filters
        </button>
      )}

      {/* Results Grid */}
      {filteredResults.length === 0 ? (
        <div className="rm-empty">
          <HiChartBar className="rm-empty-icon" />
          <h2>No results found</h2>
          <p>{allResults.length === 0
            ? 'No exams have been graded yet.'
            : 'No results match the selected filters.'
          }</p>
        </div>
      ) : (
        <>
          <div className="rm-cards-grid">
            {paginatedResults.map(({ test, results }) => {
              const questions = results.results[0]?.questions
                ? Object.keys(results.results[0].questions)
                : [];
              const avgScore = (results.results.reduce((sum, s) => sum + (s.total / s.max_total), 0) / results.total_students * 100).toFixed(1);
              const maxTotal = results.results[0]?.max_total || 0;
              const testDate = new Date(test.test_date);
              const isUpcoming = testDate >= today;

              return (
                <div key={test.test_id} className="rm-test-card">
                  {/* Card Header */}
                  <div className="rm-card-top">
                    <h3 className="rm-card-name">{test.test_name}</h3>
                    <div className="rm-card-badges">
                      {test.exam_type && (
                        <span className="rm-badge rm-badge-type">{test.exam_type}</span>
                      )}
                      <span className={`rm-badge ${isUpcoming ? 'rm-badge-upcoming' : 'rm-badge-completed'}`}>
                        {isUpcoming ? 'Upcoming' : 'Completed'}
                      </span>
                    </div>
                  </div>

                  {/* Card Meta */}
                  <div className="rm-card-meta">
                    <span className="rm-card-id">ID: {test.test_id.slice(0, 8)}</span>
                    <span className="rm-card-date">
                      <HiClock /> {formatDate(test.test_date)}
                    </span>
                  </div>

                  {/* Card Stats Row */}
                  <div className="rm-card-stats">
                    <span><HiUsers /> <strong>{results.total_students}</strong> Students</span>
                    <span><HiDocumentText /> Marks: <strong>{maxTotal}</strong></span>
                    <span><HiAcademicCap /> Grade: <strong>{test.grade}</strong></span>
                  </div>

                  {/* Subject & Avg */}
                  {test.subject && (
                    <div className="rm-card-subject">
                      {test.subject} &middot; {questions.length} Questions &middot; Avg: {avgScore}%
                    </div>
                  )}

                  {/* Card Actions */}
                  <div className="rm-card-actions">
                    <button
                      className="rm-action-btn rm-action-view"
                      onClick={() => navigate(`/results/${test.test_id}`)}
                    >
                      <HiEye /> View
                    </button>
                    <button
                      className="rm-action-btn rm-action-marks"
                      onClick={() => navigate(`/results/${test.test_id}`)}
                    >
                      <HiChartBar /> Marks
                    </button>
                    <button
                      className="rm-action-btn rm-action-report"
                      onClick={() => navigate(`/results/${test.test_id}`)}
                    >
                      <HiDownload /> Report
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="rm-pagination">
              <button
                className="rm-page-btn"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage(currentPage - 1)}
              >
                <HiChevronLeft />
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map(page => (
                <button
                  key={page}
                  className={`rm-page-num ${page === currentPage ? 'active' : ''}`}
                  onClick={() => setCurrentPage(page)}
                >
                  {page}
                </button>
              ))}
              <button
                className="rm-page-btn"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage(currentPage + 1)}
              >
                <HiChevronRight />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default ResultsManagement;
