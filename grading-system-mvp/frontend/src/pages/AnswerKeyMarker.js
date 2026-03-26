import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { gradingAPI } from '../services/api';
import { HiUpload, HiCheckCircle, HiArrowLeft, HiTrash } from 'react-icons/hi';
import './AnswerKeyMarker.css';

const API_BASE = 'http://localhost:8002';

function AnswerKeyMarker() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const testId = searchParams.get('testId');

  const [test, setTest] = useState(null);
  const [step, setStep] = useState('upload'); // 'upload' | 'mark' | 'done'
  const [pageUrls, setPageUrls] = useState([]);
  const [boundaries, setBoundaries] = useState([]);
  const [draggingIdx, setDraggingIdx] = useState(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [existingTemplate, setExistingTemplate] = useState(null);
  const [loading, setLoading] = useState(true);

  const imageContainerRef = useRef(null);
  const imageRef = useRef(null);
  const [imageHeight, setImageHeight] = useState(0);

  // Load test details and check for existing template
  useEffect(() => {
    if (!testId) return;
    const load = async () => {
      try {
        const testData = await gradingAPI.getTestDetails(testId);
        setTest(testData);
        const akInfo = await gradingAPI.getAnswerKeyInfo(testId);
        if (akInfo.exists) {
          setExistingTemplate(akInfo);
          setPageUrls(akInfo.page_urls.map(u => API_BASE + u));
          if (akInfo.boundaries && akInfo.boundaries.length > 0) {
            setBoundaries(akInfo.boundaries);
            setStep('done');
          } else {
            setStep('mark');
          }
        }
      } catch (e) {
        console.error('Failed to load test:', e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [testId]);

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setToast({ type: 'error', message: 'Please upload a PDF file' });
      return;
    }

    setLoading(true);
    try {
      const formData = new FormData();
      formData.append('answer_key', file);
      const result = await gradingAPI.uploadAnswerKey(testId, formData);
      setPageUrls(result.page_urls.map(u => API_BASE + u));
      setBoundaries([]);
      setStep('mark');
      setToast({ type: 'success', message: `Answer key uploaded (${result.page_count} pages)` });
    } catch (e) {
      setToast({ type: 'error', message: e.response?.data?.error || 'Upload failed' });
    } finally {
      setLoading(false);
    }
  };

  // When images load, compute total height
  const handleImageLoad = useCallback(() => {
    if (imageContainerRef.current) {
      const imgs = imageContainerRef.current.querySelectorAll('img');
      let totalH = 0;
      imgs.forEach(img => { totalH += img.naturalHeight; });
      setImageHeight(totalH);
    }
  }, []);

  // Click on image to add a boundary line
  const handleImageClick = useCallback((e) => {
    if (step !== 'mark' || !imageContainerRef.current) return;
    if (!test) return;

    const container = imageContainerRef.current;
    const rect = container.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    const clickY = e.clientY - rect.top + scrollTop;
    const containerHeight = container.scrollHeight;

    if (containerHeight === 0) return;

    const yPct = clickY / containerHeight;

    // Don't add if too close to existing boundary
    const tooClose = boundaries.some(b => Math.abs(b - yPct) < 0.01);
    if (tooClose) return;

    const totalQ = test.total_questions || 5;
    // Max boundaries = totalQ - 1 (splits between questions)
    if (boundaries.length >= totalQ - 1) {
      setToast({ type: 'error', message: `Already placed ${totalQ - 1} boundaries for ${totalQ} questions` });
      return;
    }

    const newBoundaries = [...boundaries, yPct].sort((a, b) => a - b);
    setBoundaries(newBoundaries);
  }, [step, boundaries, test]);

  // Drag boundary lines
  const handleMouseDown = (idx, e) => {
    e.stopPropagation();
    setDraggingIdx(idx);
  };

  const handleMouseMove = useCallback((e) => {
    if (draggingIdx === null || !imageContainerRef.current) return;
    const container = imageContainerRef.current;
    const rect = container.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    const y = e.clientY - rect.top + scrollTop;
    const containerHeight = container.scrollHeight;
    if (containerHeight === 0) return;

    const yPct = Math.max(0, Math.min(1, y / containerHeight));

    setBoundaries(prev => {
      const updated = [...prev];
      updated[draggingIdx] = yPct;
      return updated.sort((a, b) => a - b);
    });
  }, [draggingIdx]);

  const handleMouseUp = useCallback(() => {
    setDraggingIdx(null);
  }, []);

  useEffect(() => {
    if (draggingIdx !== null) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [draggingIdx, handleMouseMove, handleMouseUp]);

  const removeBoundary = (idx) => {
    setBoundaries(prev => prev.filter((_, i) => i !== idx));
  };

  // Convert boundary positions to API format
  const buildBoundaryPayload = () => {
    const sorted = [...boundaries].sort((a, b) => a - b);
    const result = [];
    const totalQ = test?.total_questions || sorted.length + 1;

    for (let i = 0; i <= sorted.length; i++) {
      const startY = i === 0 ? 0.0 : sorted[i - 1];
      const endY = i === sorted.length ? 1.0 : sorted[i];
      result.push({
        question: i + 1,
        start_y: parseFloat(startY.toFixed(6)),
        end_y: parseFloat(endY.toFixed(6)),
      });
    }

    return result.slice(0, totalQ);
  };

  const handleSave = async () => {
    if (!testId) return;
    const totalQ = test?.total_questions || 5;
    if (boundaries.length < totalQ - 1) {
      setToast({ type: 'error', message: `Place ${totalQ - 1} boundaries for ${totalQ} questions (have ${boundaries.length})` });
      return;
    }

    setSaving(true);
    try {
      const payload = buildBoundaryPayload();
      await gradingAPI.saveAnswerKeyBoundaries(testId, payload);
      setBoundaries(payload); // store structured boundaries
      setStep('done');
      setToast({ type: 'success', message: 'Boundaries saved successfully!' });
    } catch (e) {
      setToast({ type: 'error', message: e.response?.data?.error || 'Failed to save boundaries' });
    } finally {
      setSaving(false);
    }
  };

  const handleReEdit = () => {
    // Convert structured boundaries back to positions
    if (Array.isArray(boundaries) && boundaries.length > 0 && typeof boundaries[0] === 'object') {
      const positions = boundaries
        .filter((b, i) => i < boundaries.length - 1)
        .map(b => b.end_y);
      setBoundaries(positions);
    }
    setStep('mark');
  };

  if (!testId) {
    return (
      <div className="akm-page">
        <p>No test ID provided. Please navigate from the test creation flow.</p>
      </div>
    );
  }

  const totalQ = test?.total_questions || 0;
  const isStructured = boundaries.length > 0 && typeof boundaries[0] === 'object';
  const boundaryPositions = isStructured
    ? boundaries.filter((b, i) => i < boundaries.length - 1).map(b => b.end_y)
    : boundaries;

  return (
    <div className="akm-page">
      {/* Top bar */}
      <div className="akm-topbar">
        <button className="akm-btn-back" onClick={() => navigate(-1)}>
          <HiArrowLeft /> Back
        </button>
        <h2 className="akm-title">
          Answer Key Template {test ? `- ${test.test_name}` : ''}
        </h2>
        {step === 'mark' && (
          <div className="akm-topbar-actions">
            <span className="akm-boundary-count">
              {boundaryPositions.length} / {Math.max(0, totalQ - 1)} boundaries
            </span>
            <button
              className="akm-btn-save"
              onClick={handleSave}
              disabled={saving || boundaryPositions.length < totalQ - 1}
            >
              {saving ? 'Saving...' : 'Save Boundaries'}
            </button>
          </div>
        )}
        {step === 'done' && (
          <div className="akm-topbar-actions">
            <span className="akm-done-badge"><HiCheckCircle /> Boundaries Saved</span>
            <button className="akm-btn-outline" onClick={handleReEdit}>Edit Boundaries</button>
          </div>
        )}
      </div>

      {/* Toast */}
      {toast && (
        <div className={`akm-toast akm-toast-${toast.type}`} onClick={() => setToast(null)}>
          {toast.message}
        </div>
      )}

      {loading && <div className="akm-loading">Loading...</div>}

      {/* Step: Upload */}
      {step === 'upload' && !loading && (
        <div className="akm-upload-section">
          <div className="akm-upload-card">
            <HiUpload className="akm-upload-icon" />
            <h3>Upload Answer Key PDF</h3>
            <p>
              The answer key has the same layout as student answer sheets.
              Upload it here, then mark where each question starts and ends.
            </p>
            <label className="akm-upload-btn">
              Choose PDF File
              <input type="file" accept=".pdf" onChange={handleFileUpload} hidden />
            </label>
          </div>
          {test && (
            <div className="akm-info-card">
              <h4>Test Info</h4>
              <p><strong>Name:</strong> {test.test_name}</p>
              <p><strong>Grade:</strong> {test.grade}</p>
              <p><strong>Questions:</strong> {test.total_questions}</p>
              <p><strong>Subject:</strong> {test.subject}</p>
            </div>
          )}
        </div>
      )}

      {/* Step: Mark Boundaries */}
      {(step === 'mark' || step === 'done') && !loading && (
        <div className="akm-marker-section">
          <div className="akm-sidebar">
            <h4>Instructions</h4>
            {step === 'mark' ? (
              <ul className="akm-instructions">
                <li>Click between questions to place boundary lines</li>
                <li>Drag lines to adjust their position</li>
                <li>You need <strong>{totalQ - 1}</strong> boundaries for {totalQ} questions</li>
                <li>Right-click or use the X to remove a boundary</li>
              </ul>
            ) : (
              <div className="akm-done-info">
                <HiCheckCircle className="akm-done-icon" />
                <p>Boundaries are saved! When student answer sheets are uploaded, they will be split using these boundaries.</p>
              </div>
            )}

            <h4>Question Regions</h4>
            <div className="akm-regions-list">
              {(() => {
                const sorted = [...boundaryPositions].sort((a, b) => a - b);
                const regions = [];
                for (let i = 0; i <= sorted.length; i++) {
                  const startPct = i === 0 ? 0 : sorted[i - 1];
                  const endPct = i === sorted.length ? 1 : sorted[i];
                  regions.push(
                    <div key={i} className="akm-region-item">
                      <span className="akm-region-label">Q{i + 1}</span>
                      <span className="akm-region-range">
                        {(startPct * 100).toFixed(1)}% - {(endPct * 100).toFixed(1)}%
                      </span>
                    </div>
                  );
                }
                return regions;
              })()}
            </div>
          </div>

          <div
            className={`akm-image-container ${step === 'mark' ? 'akm-clickable' : ''}`}
            ref={imageContainerRef}
            onClick={step === 'mark' ? handleImageClick : undefined}
          >
            {pageUrls.map((url, idx) => (
              <img
                key={idx}
                src={url}
                alt={`Answer key page ${idx + 1}`}
                className="akm-page-image"
                onLoad={handleImageLoad}
                ref={idx === 0 ? imageRef : undefined}
                draggable={false}
              />
            ))}

            {/* Boundary lines */}
            {boundaryPositions.map((yPct, idx) => (
              <div
                key={idx}
                className={`akm-boundary-line ${step === 'mark' ? 'akm-draggable' : ''}`}
                style={{ top: `${yPct * 100}%` }}
                onMouseDown={step === 'mark' ? (e) => handleMouseDown(idx, e) : undefined}
              >
                <span className="akm-boundary-label">
                  Q{idx + 1} | Q{idx + 2}
                </span>
                {step === 'mark' && (
                  <button
                    className="akm-boundary-remove"
                    onClick={(e) => { e.stopPropagation(); removeBoundary(idx); }}
                  >
                    <HiTrash />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default AnswerKeyMarker;
