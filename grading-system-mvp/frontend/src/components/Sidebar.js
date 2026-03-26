import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  HiChevronLeft, HiMenuAlt2,
  HiViewGrid, HiClipboardList,
  HiChartBar
} from 'react-icons/hi';
import './Sidebar.css';

const Sidebar = ({ onCollapseChange }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (onCollapseChange) onCollapseChange(collapsed);
  }, [collapsed, onCollapseChange]);

  const isActive = (path) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  };

  const navItems = [
    { path: '/', icon: HiViewGrid, label: 'Dashboard' },
    { path: '/exam-management', icon: HiClipboardList, label: 'Exam Management' },
    { path: '/results-management', icon: HiChartBar, label: 'Results Management' },
    { path: '/precision-metrics', icon: HiChartBar, label: 'Precision Metrics' },
  ];

  return (
    <aside className={`sb ${collapsed ? 'sb-collapsed' : ''}`}>
      {/* Brand */}
      <div className="sb-brand">
        <img
          src="/eduvate-logo.png"
          alt="Eduvate"
          className={`sb-brand-logo ${collapsed ? 'sb-brand-logo-small' : ''}`}
          onError={(e) => { e.target.src = '/eduvate-logo.svg'; }}
        />
      </div>

      {/* Navigation */}
      <nav className="sb-nav">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.path);
          return (
            <button
              key={item.path}
              className={`sb-nav-item ${active ? 'active' : ''}`}
              onClick={() => navigate(item.path)}
              title={item.label}
            >
              <Icon className="sb-nav-icon" />
              {!collapsed && <span className="sb-nav-label">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="sb-footer">
        {!collapsed && (
          <div className="sb-footer-links">
            <span>Orchids International School</span>
          </div>
        )}
        <button
          className="sb-toggle"
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? 'Expand' : 'Collapse'}
        >
          {collapsed ? <HiMenuAlt2 /> : <HiChevronLeft />}
        </button>
      </div>
    </aside>
  );
};

export default Sidebar;
