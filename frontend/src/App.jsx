import { useState, useEffect } from 'react';

function App() {
  const [issue, setIssue] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tickets, setTickets] = useState([]); // NEW: State for database history

  // NEW: Fetch all tickets from the database
  const fetchTickets = async () => {
    try {
      const response = await fetch('http://localhost:8000/tickets');
      const data = await response.json();
      setTickets(data.tickets);
    } catch (error) {
      console.error("Error fetching tickets:", error);
    }
  };

  // NEW: Load tickets when the app starts
  useEffect(() => {
    fetchTickets();
  }, []);

  const analyzeTicket = async () => {
    if (!issue) return;
    setLoading(true);
    
    try {
      const response = await fetch('http://localhost:8000/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: issue })
      });
      
      const data = await response.json();
      setResult(data.ai_analysis);
      
      // NEW: Refresh the dashboard instantly after saving a new ticket
      fetchTickets();
      setIssue(''); // Clear the input box
    } catch (error) {
      console.error("Error connecting to backend:", error);
    }
    
    setLoading(false);
  };

  return (
    <div style={{ maxWidth: '800px', margin: '50px auto', fontFamily: 'sans-serif' }}>
      <h1>🚀 QuickDesk AI Triage</h1>
      
      {/* --- SUBMIT TICKET SECTION --- */}
      <div style={{ marginBottom: '40px', padding: '20px', backgroundColor: '#f4f4f9', borderRadius: '8px' }}>
        <h3>Submit a New Issue</h3>
        <textarea
          value={issue}
          onChange={(e) => setIssue(e.target.value)}
          rows="4"
          style={{ width: '100%', padding: '10px', fontSize: '16px', marginBottom: '10px' }}
          placeholder="Describe the IT issue here..."
        />
        <button 
          onClick={analyzeTicket} 
          disabled={loading}
          style={{ padding: '10px 20px', fontSize: '16px', cursor: 'pointer', backgroundColor: '#007bff', color: 'white', border: 'none', borderRadius: '5px' }}
        >
          {loading ? 'AI is thinking...' : 'Analyze & Save Ticket'}
        </button>

        {result && (
          <div style={{ marginTop: '15px', padding: '15px', borderLeft: '4px solid #28a745', backgroundColor: '#e9f7ef' }}>
            <strong>Latest Analysis:</strong> {result.priority} - {result.category}
          </div>
        )}
      </div>

      {/* --- ADMIN DASHBOARD SECTION --- */}
      <h2>🗄️ Database History</h2>
      {tickets.length === 0 ? (
        <p>No tickets in the database yet.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
          {tickets.map((t, index) => (
            <div key={index} style={{ padding: '15px', border: '1px solid #ddd', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ flex: 1, paddingRight: '20px' }}>
                <p style={{ margin: '0 0 8px 0' }}><strong>Issue:</strong> {t.description}</p>
                <p style={{ margin: 0, fontSize: '14px', color: '#555' }}><em>Reason: {t.reason}</em></p>
              </div>
              <div style={{ textAlign: 'right', minWidth: '150px' }}>
                <h3 style={{ margin: '0 0 5px 0', color: t.priority === 'P1' ? '#dc3545' : '#007bff' }}>{t.priority}</h3>
                <span style={{ backgroundColor: '#eee', padding: '4px 8px', borderRadius: '4px', fontSize: '12px' }}>{t.category}</span>
                <p style={{ margin: '5px 0 0 0', fontSize: '12px', color: '#888' }}>{new Date(t.created_at).toLocaleDateString()}</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;